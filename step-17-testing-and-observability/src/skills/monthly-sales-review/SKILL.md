---
name: monthly-sales-review
description: Prepare a monthly sales review of the connected company, with charts, large orders, a short narrative and recommendations. Use when the user asks for a monthly review, a sales review, or how a month went.
metadata:
  version: "1.1.0"
---
# Monthly sales review

Review one month of the connected company's sales. Use only this server's tools. They already work only on the user's own company, so never ask for a company or user ID.

## 1. Pick the month

Call `get_sales_summary` with `group_by: "month"`. It shows the trend as a chart, newest month first. Review the month the user named. If they named none, take the newest month that has finished, and say which month you chose. If the newest month is still running, say so before comparing it with a full one.

## 2. Look inside the month

Set `from` and `to` to the month's first and last day.

- `get_sales_summary` with `group_by: "product"`: what sold.
- `get_sales_summary` with `group_by: "customer"`: who bought.

Compare with the month before, from step 1. For a product or customer comparison, call the same summary again for the earlier month, and only when it would change what you say.

## 3. Check large orders

Call `get_company_settings` for the currency and the large sale threshold. Then call `list_orders` for the month with `limit: 50`, and follow `next_cursor` until it ends. Name the orders whose total reaches the threshold. Don't add up order pages to get totals: use the summaries.

## 4. Apply the company's playbook

Load the `company-playbook` skill, unless you already have its text. Compare the month with its targets, use its product terms, and end with its sign-off steps. Where a target is null or a list is empty, say it isn't set, and don't invent one.

## 5. Choose what to show

The summaries draw bar charts and `list_orders` draws a table. Don't write those figures out again as tables. Don't call a tool only to draw one more chart.

## 6. Write the review

Keep it under 200 words:

1. **Headline:** revenue, orders and units for the month, in the company's currency, and the change from the month before.
2. **What drove it:** the products and customers that moved the result.
3. **Large orders:** those over the threshold, or "none".
4. **Against targets:** only if the playbook has them.
5. **Recommendations:** at most three, each tied to a number above.
6. **Sign-off:** the playbook's steps, as a list for the user to do. Never say a step is done.

Use only figures the tools returned. If something is missing, say so.
