# MCP product inventory

The 8 product manifests in this checkout declare **125 tools**. The gateway adds twelve core tools. Individual connections see only eligible tools. Installation, user and agent grants, live product state, record permissions and policy can narrow this list further.

**Read list** marks tools eligible for a [portable read request](mcp-permissions.md#prepare-a-read-list). Accounts verifies the target connection and current declaration before preview. Other tools require manual selection.

Run `pnpm mcp:verify:invocations` for [local invocation checks](../testing/mcp-evidence.md#application-calls-by-role). They exercise role exclusions, policy refusals and allowed reads against seeded products. Change and credential tests stop before execution.

Regenerate with `pnpm mcp:inventory` from `platform`. The test compares each configured service with the product Worker and reviews each manifest. This table describes source configuration. [Release checks](../runbooks/mcp.md) establish deployment readiness.

| App | Worker | Read | Write | Destructive | External | Total |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| [Billing](#billing) | `admetos-billing` | 2 | 0 | 0 | 0 | 2 |
| [Candor](#candor) | `admetos-candor` | 8 | 5 | 0 | 5 | 18 |
| [Cards](#cards) | `admetos-cards` | 2 | 1 | 0 | 1 | 4 |
| [Collab](#collab) | `admetos-collab` | 3 | 0 | 0 | 0 | 3 |
| [Connections](#connections) | `admetos-connections` | 30 | 18 | 10 | 8 | 66 |
| [Drive](#drive) | `admetos-drive` | 6 | 13 | 0 | 2 | 21 |
| [Messaging](#messaging) | `admetos-messaging` | 1 | 1 | 0 | 1 | 3 |
| [Research](#research) | `admetos-research` | 3 | 0 | 0 | 5 | 8 |

## Billing

`MCP_PRODUCT_BILLING` → `https://billing.admetos.org/mcp`

| Name on the gateway | Effect | Required scopes | Principal | Output | Special handling | Read list |
| --- | --- | --- | --- | --- | --- | --- |
| `billing_org_budgets` | read | `billing:summary` | person (admin or owner) | trusted | billing | Yes |
| `billing_wallet_summary` | read | `billing:summary` | person (admin or owner) | trusted | billing | Yes |

## Candor

`MCP_PRODUCT_CANDOR` → `https://candor.sh/mcp`

| Name on the gateway | Effect | Required scopes | Principal | Output | Special handling | Read list |
| --- | --- | --- | --- | --- | --- | --- |
| `candor_access_requests_list` | read | `drive:app` | agent, person | untrusted | — | Yes |
| `candor_access_revoke` | write | `drive:app` | agent, person (admin or owner) | trusted | manual undo | — |
| `candor_answer_propose` | write | `drive:app` | agent, person | untrusted | manual undo | — |
| `candor_answers_search` | read | `drive:app` | agent, person | untrusted | — | Yes |
| `candor_disclosure_log_verify` | read | `drive:app` | agent, person | trusted | — | Yes |
| `candor_disclosures_list` | read | `drive:app` | agent, person | trusted | — | Yes |
| `candor_evidence_get` | read | `drive:app` | agent, person | trusted | — | Yes |
| `candor_evidence_list` | read | `drive:app` | agent, person | trusted | — | Yes |
| `candor_evidence_restrict_tier` | write | `drive:app` | agent, person (admin or owner) | trusted | manual undo | — |
| `candor_evidence_set_tier` | external | `drive:app` | person (admin or owner) | trusted | inverse | — |
| `candor_review_archive` | write | `drive:app` | agent, person (admin or owner) | trusted | manual undo | — |
| `candor_review_draft` | external | `drive:app` | person | untrusted | billing, manual undo | — |
| `candor_review_get` | read | `drive:app` | agent, person | untrusted | — | Yes |
| `candor_review_import` | external | `drive:app` | person (admin or owner) | trusted | billing, inverse | — |
| `candor_review_list` | read | `drive:app` | agent, person | untrusted | — | Yes |
| `candor_review_submit` | external | `drive:app` | person (admin or owner) | trusted | irreversible | — |
| `candor_trust_page_propose` | write | `drive:app` | agent, person | trusted | manual undo | — |
| `candor_trust_page_rollback` | external | `drive:app` | person (admin or owner) | trusted | manual undo | — |

## Cards

`MCP_PRODUCT_CARDS` → `https://cards.admetos.org/mcp`

| Name on the gateway | Effect | Required scopes | Principal | Output | Special handling | Read list |
| --- | --- | --- | --- | --- | --- | --- |
| `cards_cancel_payment` | write | `cards:pay` | agent, person (admin or owner) | untrusted | — | — |
| `cards_get_payment` | read | `cards:pay` | agent, person (admin or owner) | untrusted | — | — |
| `cards_list_cards` | read | `cards:pay` | agent, person | untrusted | — | — |
| `cards_pay` | external | `cards:pay` | agent | untrusted | billing, issues a credential, inverse | — |

## Collab

`MCP_PRODUCT_COLLAB` → `https://collab.admetos.org/mcp`

| Name on the gateway | Effect | Required scopes | Principal | Output | Special handling | Read list |
| --- | --- | --- | --- | --- | --- | --- |
| `collab_list_comments` | read | `collab:read` | person, agent | untrusted | — | Yes |
| `collab_list_threads` | read | `collab:read` | person, agent | untrusted | — | Yes |
| `collab_recent_notifications` | read | `collab:inbox` | person, agent | untrusted | — | Yes |

## Connections

`MCP_PRODUCT_CONNECTIONS` → `https://connections.admetos.org/mcp`

| Name on the gateway | Effect | Required scopes | Principal | Output | Special handling | Read list |
| --- | --- | --- | --- | --- | --- | --- |
| `connections_cloudflare_create_dns_record` | write | `connections:use` | agent, person | untrusted | inverse | — |
| `connections_cloudflare_delete_dns_record` | destructive | `connections:use` | agent, person | untrusted | — | — |
| `connections_cloudflare_get_dns_record` | read | `connections:use` | agent, person | untrusted | — | Yes |
| `connections_cloudflare_list_accounts` | read | `connections:use` | agent, person | untrusted | — | Yes |
| `connections_cloudflare_list_dns_records` | read | `connections:use` | agent, person | untrusted | — | Yes |
| `connections_cloudflare_list_workers` | read | `connections:use` | agent, person | untrusted | — | Yes |
| `connections_cloudflare_list_zones` | read | `connections:use` | agent, person | untrusted | — | Yes |
| `connections_cloudflare_purge_cache` | destructive | `connections:use` | agent, person | untrusted | — | — |
| `connections_exa_search` | external | `connections:use` | agent, person | untrusted | billing | — |
| `connections_firecrawl_scrape` | external | `connections:use` | agent, person | untrusted | billing | — |
| `connections_firecrawl_search` | external | `connections:use` | agent, person | untrusted | billing | — |
| `connections_github_close_pull_request` | write | `connections:use` | agent, person | untrusted | manual undo | — |
| `connections_github_create_an_issue` | write | `connections:use` | agent, person | untrusted | manual undo | — |
| `connections_github_create_an_issue_comment` | write | `connections:use` | agent, person | untrusted | manual undo | — |
| `connections_github_create_branch` | write | `connections:use` | agent, person | untrusted | inverse | — |
| `connections_github_create_pull_request` | write | `connections:use` | agent, person | untrusted | inverse | — |
| `connections_github_delete_branch` | destructive | `connections:use` | agent, person | untrusted | — | — |
| `connections_github_force_update_branch` | destructive | `connections:use` | agent, person | untrusted | — | — |
| `connections_github_get_branch` | read | `connections:use` | agent, person | untrusted | — | Yes |
| `connections_github_get_file` | read | `connections:use` | agent, person | untrusted | — | Yes |
| `connections_github_get_pull_request` | read | `connections:use` | agent, person | untrusted | — | Yes |
| `connections_github_get_repository` | read | `connections:use` | agent, person | untrusted | — | Yes |
| `connections_github_list_pull_requests` | read | `connections:use` | agent, person | untrusted | — | Yes |
| `connections_github_list_repository_issues` | read | `connections:use` | agent, person | untrusted | — | Yes |
| `connections_github_list_workflow_runs` | read | `connections:use` | agent, person | untrusted | — | Yes |
| `connections_github_merge_pull_request` | destructive | `connections:use` | agent, person | untrusted | — | — |
| `connections_gmail_create_email_draft` | write | `connections:use` | agent, person | untrusted | manual undo | — |
| `connections_gmail_fetch_emails` | read | `connections:use` | agent, person | untrusted | — | Yes |
| `connections_gmail_fetch_message_by_message_id` | read | `connections:use` | agent, person | untrusted | — | Yes |
| `connections_gmail_list_threads` | read | `connections:use` | agent, person | untrusted | — | Yes |
| `connections_gmail_move_to_trash` | write | `connections:use` | agent, person | untrusted | inverse | — |
| `connections_gmail_reply_to_thread` | external | `connections:use` | agent, person | untrusted | — | — |
| `connections_gmail_send_email` | external | `connections:use` | agent, person | untrusted | — | — |
| `connections_gmail_untrash_message` | write | `connections:use` | agent, person | untrusted | inverse | — |
| `connections_googleads_get_campaign_by_name` | read | `connections:use` | agent, person | trusted | — | Yes |
| `connections_googlecalendar_create_event` | external | `connections:use` | agent, person | untrusted | — | — |
| `connections_googlecalendar_delete_event` | destructive | `connections:use` | agent, person | untrusted | — | — |
| `connections_googlecalendar_events_list` | read | `connections:use` | agent, person | untrusted | — | Yes |
| `connections_googlecalendar_find_free_slots` | read | `connections:use` | agent, person | trusted | — | Yes |
| `connections_googledocs_create_document` | write | `connections:use` | agent, person | untrusted | manual undo | — |
| `connections_googledocs_get_document_by_id` | read | `connections:use` | agent, person | untrusted | — | Yes |
| `connections_googledrive_create_folder` | write | `connections:use` | agent, person | untrusted | manual undo | — |
| `connections_googledrive_find_file` | read | `connections:use` | agent, person | untrusted | — | Yes |
| `connections_googlesheets_batch_get` | read | `connections:use` | agent, person | untrusted | — | Yes |
| `connections_googlesheets_batch_update` | write | `connections:use` | agent, person | untrusted | manual undo | — |
| `connections_hubspot_create_contact` | write | `connections:use` | agent, person | untrusted | manual undo | — |
| `connections_hubspot_list_contacts` | read | `connections:use` | agent, person | untrusted | — | Yes |
| `connections_jira_create_issue` | write | `connections:use` | agent, person | untrusted | manual undo | — |
| `connections_jira_search_for_issues_using_jql_get` | read | `connections:use` | agent, person | untrusted | — | Yes |
| `connections_linear_create_linear_issue` | write | `connections:use` | agent, person | untrusted | manual undo | — |
| `connections_linear_list_linear_issues` | read | `connections:use` | agent, person | untrusted | — | Yes |
| `connections_metaads_get_insights` | read | `connections:use` | agent, person | trusted | — | Yes |
| `connections_notion_create_notion_page` | write | `connections:use` | agent, person | untrusted | manual undo | — |
| `connections_notion_search_notion_page` | read | `connections:use` | agent, person | untrusted | — | Yes |
| `connections_salesforce_create_lead` | write | `connections:use` | agent, person | untrusted | manual undo | — |
| `connections_salesforce_run_soql_query` | read | `connections:use` | agent, person | untrusted | — | Yes |
| `connections_slack_fetch_conversation_history` | read | `connections:use` | agent, person | untrusted | — | Yes |
| `connections_slack_send_message` | external | `connections:use` | agent, person | untrusted | — | — |
| `connections_tavily_search` | external | `connections:use` | agent, person | untrusted | billing | — |
| `connections_vercel_create_deployment` | destructive | `connections:use` | agent, person | untrusted | — | — |
| `connections_vercel_create_env_var` | write | `connections:use` | agent, person | untrusted | secrets, manual undo | — |
| `connections_vercel_delete_project` | destructive | `connections:use` | agent, person | untrusted | — | — |
| `connections_vercel_list_deployments` | read | `connections:use` | agent, person | untrusted | — | Yes |
| `connections_vercel_list_projects` | read | `connections:use` | agent, person | untrusted | — | Yes |
| `connections_vercel_promote_deployment` | destructive | `connections:use` | agent, person | untrusted | — | — |
| `connections_vercel_rollback_deployment` | destructive | `connections:use` | agent, person | untrusted | — | — |

## Drive

`MCP_PRODUCT_DRIVE` → `https://drive.admetos.org/mcp`

| Name on the gateway | Effect | Required scopes | Principal | Output | Special handling | Read list |
| --- | --- | --- | --- | --- | --- | --- |
| `drive_apply_bulk_plan` | write | `drive:write` | agent, person | untrusted | inverse | — |
| `drive_copy_file` | write | `drive:write` | agent, person | untrusted | inverse | — |
| `drive_create_file` | write | `drive:write` | agent, person | untrusted | inverse | — |
| `drive_create_folder` | write | `drive:write` | agent, person | untrusted | inverse | — |
| `drive_forget_folder` | write | `drive:write` | person | untrusted | manual undo | — |
| `drive_get_bulk_plan` | read | `drive:read` | agent, person | untrusted | — | Yes |
| `drive_get_file` | read | `drive:read` | agent, person | untrusted | — | Yes |
| `drive_list_activity` | read | `drive:read` | agent, person | untrusted | — | Yes |
| `drive_list_files` | read | `drive:read` | agent, person | untrusted | — | Yes |
| `drive_move_file` | write | `drive:write` | agent, person | untrusted | manual undo | — |
| `drive_plan_bulk` | write | `drive:write` | agent, person | untrusted | — | — |
| `drive_plan_copy` | write | `drive:write` | agent, person | untrusted | — | — |
| `drive_read_file` | read | `drive:read` | agent, person | untrusted | — | Yes |
| `drive_remember_folder` | external | `drive:write` | person | untrusted | inverse | — |
| `drive_restore_file` | write | `drive:write` | agent, person | untrusted | inverse | — |
| `drive_restore_version` | write | `drive:write` | agent, person | untrusted | manual undo | — |
| `drive_search_files` | read | `drive:read` | agent, person | untrusted | — | Yes |
| `drive_share_file` | external | `drive:write` | agent, person | untrusted | inverse | — |
| `drive_trash_file` | write | `drive:write` | agent, person | untrusted | inverse | — |
| `drive_unshare_file` | write | `drive:write` | agent, person | untrusted | manual undo | — |
| `drive_update_file` | write | `drive:write` | agent, person | untrusted | inverse | — |

## Messaging

`MCP_PRODUCT_MESSAGING` → `https://messaging.admetos.org/mcp`

| Name on the gateway | Effect | Required scopes | Principal | Output | Special handling | Read list |
| --- | --- | --- | --- | --- | --- | --- |
| `messaging_inbox` | write | `messaging:read` | agent | untrusted | — | — |
| `messaging_peek` | read | `messaging:read` | agent | untrusted | — | Yes |
| `messaging_send` | external | `messaging:send` | agent | trusted | — | — |

## Research

`MCP_PRODUCT_RESEARCH` → `https://research.admetos.org/mcp`

| Name on the gateway | Effect | Required scopes | Principal | Output | Special handling | Read list |
| --- | --- | --- | --- | --- | --- | --- |
| `research_catalog_call` | external | `catalog:call` | person | untrusted | billing | — |
| `research_catalog_describe` | read | `catalog:call` | person | untrusted | — | — |
| `research_catalog_search` | read | `catalog:call` | person | untrusted | — | — |
| `research_extract_pages` | external | `research:read` | agent, person | untrusted | billing | — |
| `research_find_entities` | external | `research:read` | agent, person | untrusted | billing | — |
| `research_get_task` | read | `research:read` | agent, person | untrusted | — | — |
| `research_search_web` | external | `research:read` | agent, person | untrusted | billing | — |
| `research_start_task` | external | `research:run` | agent, person | untrusted | billing | — |
