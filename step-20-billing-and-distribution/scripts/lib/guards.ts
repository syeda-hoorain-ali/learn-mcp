// Checks the safety rules in the database's own catalog. The tests run them on a
// throwaway Postgres, and `npm run neon:check` runs them on Neon.
import type { MigrationDatabase } from "./migrate";

// The schemas this app and its extensions make, not Postgres's own.
const NOT_SYSTEM = String.raw`n.nspname <> 'information_schema' AND n.nspname !~ '^pg_'`;

const POLICY = String.raw`^\(org_id = current_setting\('app\.tenant_id'::text, true\)\)$`;

// Step 20's one narrow way in for Stripe's webhook, which arrives with no company
// set: two functions that return only the company for a Checkout session or a
// subscription id. They are the only allowed exceptions to the rules below, and
// only while they run as billing_lookup, a role that can't sign in or skip
// row-level security, and that reads those tables through its own two policies.
const LOOKUP_ROLE = "billing_lookup";
const LOOKUP_POLICIES = ["billing_checkouts.lookup_by_session", "company_plans.lookup_by_subscription"];
const LOOKUP_FUNCTIONS = ["billing_company_for_session", "billing_company_for_subscription"];
const list = (names: string[]) => names.map((name) => `'${name}'`).join(", ");

const RULES: [broken: string, sql: string][] = [
  [
    "the billing lookup role can sign in, skip row-level security or belongs to another role",
    `SELECT rolname AS name FROM pg_roles WHERE rolname = '${LOOKUP_ROLE}'
       AND (rolcanlogin OR rolbypassrls OR rolsuper
            OR EXISTS (SELECT 1 FROM pg_auth_members m WHERE m.member = pg_roles.oid))`,
  ],
  [
    "the connector role is missing, or can skip row-level security",
    `SELECT 'app_connector' AS name WHERE NOT EXISTS (
       SELECT 1 FROM pg_roles WHERE rolname = 'app_connector' AND NOT rolbypassrls AND NOT rolsuper)`,
  ],
  [
    "the connector role belongs to another role",
    `SELECT r.rolname AS name FROM pg_auth_members m
     JOIN pg_roles r ON r.oid = m.roleid
     JOIN pg_roles c ON c.oid = m.member WHERE c.rolname = 'app_connector'`,
  ],
  [
    "a table with org_id lacks forced row-level security or a policy",
    `SELECT n.nspname || '.' || c.relname AS name FROM pg_class c
     JOIN pg_namespace n ON n.oid = c.relnamespace
     JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'org_id' AND NOT a.attisdropped
     WHERE c.relkind IN ('r', 'p') AND ${NOT_SYSTEM}
       AND NOT (c.relrowsecurity AND c.relforcerowsecurity
                AND EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid))`,
  ],
  [
    "a policy doesn't compare org_id with the company setting, or isn't for all roles",
    `SELECT schemaname || '.' || tablename || '.' || policyname AS name FROM pg_policies
     WHERE (roles::text <> '{public}'
        OR coalesce(qual, '') !~ '${POLICY.replaceAll("'", "''")}'
        OR coalesce(with_check, '') !~ '${POLICY.replaceAll("'", "''")}')
       -- The lookup role's own read-only policies, and only those.
       AND NOT (schemaname = 'public' AND tablename || '.' || policyname IN (${list(LOOKUP_POLICIES)})
                AND roles::text = '{${LOOKUP_ROLE}}' AND cmd = 'SELECT')`,
  ],
  [
    "the owner, everyone or the connector role may TRUNCATE",
    `SELECT n.nspname || '.' || c.relname AS name FROM pg_class c
     JOIN pg_namespace n ON n.oid = c.relnamespace
     CROSS JOIN LATERAL aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) g
     WHERE c.relkind IN ('r', 'p') AND n.nspname IN ('public', 'staging')
       AND g.privilege_type = 'TRUNCATE'
       AND (g.grantee IN (0, c.relowner)
            OR g.grantee = (SELECT oid FROM pg_roles WHERE rolname = 'app_connector'))`,
  ],
  [
    "the connector role can run a SECURITY DEFINER function",
    `SELECT n.nspname || '.' || p.proname AS name FROM pg_proc p
     JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE p.prosecdef AND ${NOT_SYSTEM}
       AND has_schema_privilege('app_connector', n.oid, 'USAGE')
       AND has_function_privilege('app_connector', p.oid, 'EXECUTE')
       -- The two lookups, only while billing_lookup owns them.
       AND NOT (n.nspname = 'public' AND p.proname IN (${list(LOOKUP_FUNCTIONS)})
                AND pg_get_userbyid(p.proowner) = '${LOOKUP_ROLE}')`,
  ],
  [
    "the connector role can read a materialized view, or a view that isn't security_invoker",
    `SELECT n.nspname || '.' || c.relname AS name FROM pg_class c
     JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE c.relkind IN ('v', 'm') AND ${NOT_SYSTEM}
       AND has_schema_privilege('app_connector', n.oid, 'USAGE')
       AND has_table_privilege('app_connector', c.oid, 'SELECT')
       AND NOT (c.relkind = 'v' AND coalesce(c.reloptions, '{}')
                && ARRAY['security_invoker=true', 'security_invoker=on'])`,
  ],
];

/** Returns one line for each broken rule. An empty list means all rules hold. */
export async function brokenGuards(db: MigrationDatabase): Promise<string[]> {
  const broken: string[] = [];
  for (const [rule, sql] of RULES) {
    const rows = await db.rows(sql);
    if (rows.length) broken.push(`${rule}: ${rows.map((row) => row.name).join(", ")}`);
  }
  return broken;
}
