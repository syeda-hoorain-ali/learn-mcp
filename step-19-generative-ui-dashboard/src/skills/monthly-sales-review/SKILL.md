---
name: monthly-sales-review
description: Prepare a monthly sales review of the connected company, with charts, large orders, a short narrative and recommendations. Use when the user asks for a monthly review, a sales review, or how a month went.
metadata:
  version: "1.2.0"
---
# Monthly sales review

Review one month of the connected company's sales. Use only this server's tools. They already work only on the user's own company, so never ask for a company or user ID.

## 1. Show the month on the dashboard

Review the month the user named. If they named none, take the newest month that has finished (`period: "last_month"`), and say which month you chose.

Call `show_sales_dashboard` once: with `period: "last_month"` or `"this_month"`, or with `from` and `to` set to the named month's first and last day. It shows revenue, orders, units and average order against the month before, progress to the playbook's monthly targets, and the top five products and customers, so you don't need separate summaries for them. If the month is still running, say so before comparing it with a full one.

## 2. Look closer only where it changes the review

If a product or customer outside the top five matters, call `get_sales_summary` for the month with `group_by: "product"` or `"customer"`. Don't call it only to repeat what the dashboard showed.

## 3. Check large orders

Call `get_company_settings` for the currency and the large sale threshold. Then call `list_orders` for the month with `limit: 50`, and follow `next_cursor` until it ends. Name the orders whose total reaches the threshold. Don't add up order pages to get totals: use the summaries.

## 4. Apply the company's playbook

Load the `company-playbook` skill, unless you already have its text. The dashboard already measured the month against its targets; use its product terms, and end with its sign-off steps. Where a target is null or a list is empty, say it isn't set, and don't invent one.

## 5. Choose what to show

The dashboard, the summaries and `list_orders` each show the user a screen. Don't write those figures out again as tables. Don't call a tool only to draw one more chart.

## 6. Write the review

Keep it under 200 words:

1. **Headline:** revenue, orders and units for the month, in the company's currency, and the change from the month before.
2. **What drove it:** the products and customers that moved the result.
3. **Large orders:** those over the threshold, or "none".
4. **Against targets:** only if the playbook has them.
5. **Recommendations:** at most three, each tied to a number above.
6. **Sign-off:** the playbook's steps, as a list for the user to do. Never say a step is done.

Use only figures the tools returned. If something is missing, say so.
