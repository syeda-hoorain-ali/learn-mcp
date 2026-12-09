---
name: weekly-reorder-review
description: "Run the weekly reorder review of the connected company's stockroom (what is low, what is already on order, what to order from each supplier, and what needs a manager). Use when the user asks for a reorder review, a weekly stock check, or what to order this week."
metadata:
  version: "1.0.0"
---
# Weekly reorder review

Review the connected company's stock and propose what to order. Use only this server's tools. They already work only on the user's own company, so never ask for a company or user ID.

## 1. Start from the dashboard

Call `show_inventory_dashboard` once. It shows stock value, how many products are low or out, the orders still on their way and the products furthest below their reorder point. If nothing is low and nothing is out of stock, say so, and stop after step 5.

## 2. List what is low

Call `get_stock_levels` with `only_low: true`. Each row has `suggested_qty`: what to order now. A product with `suggested_qty` 0 is low but already covered by an order on its way (`on_order`), so don't order it again. Use `limit: 100` if there are many.

## 3. Check what is already coming

Call `list_purchase_orders` for status `pending_approval`, then `sent`. Name any order that is late: call `answer_inventory_question` with `late_deliveries`. Don't propose a second order for a product a late order already covers: suggest chasing the supplier instead.

## 4. Apply the company's playbook

Load the `company-playbook` skill, unless you already have its text. Keep the proposed orders within `weekly_reorder_budget` and `max_open_orders` where they are set, and say which low products you left for next week and why. Read the supplier notes for each supplier you order from. Where a value is null or a list is empty, say it isn't set, and don't invent one.

## 5. Propose, then act only when told

Group the proposal by supplier: one purchase order per supplier, each product with its `suggested_qty` and cost, and each order's total. Do not save anything yet. Ask the user which orders to make.

When the user agrees, call `open_reorder_form` for an order they want to adjust, or `add_to_draft` and `submit_draft` for one they approve as it stands. Say that an order over the company's approval amount waits for a manager, and list the approval steps from the playbook for the user to do. Never carry one out yourself or say it is done.

## 6. Write the review

Keep it under 200 words:

1. **Headline:** how many products are low, how many are out, and what is on its way.
2. **Proposed orders:** by supplier, with totals in the company's currency.
3. **Left out:** low products you didn't order, with the reason.
4. **Late deliveries:** orders to chase, or "none".
5. **Approvals:** which orders need a manager, and the playbook's steps.

Use only figures the tools returned. If something is missing, say so.
