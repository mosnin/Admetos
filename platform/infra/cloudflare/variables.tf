variable "account_id" {
  description = "The Cloudflare account that holds every zone, bucket and widget."
  type        = string
}

variable "domains" {
  description = <<-EOT
    One entry per product domain. Keys are the apex.
    plan:     the zone's Cloudflare plan (free, pro, business, enterprise); decides which features apply.
    hosting:  vercel (apex A and www CNAME to Vercel's documented records),
              edge (proxied placeholder records and a route to the admetos-edge Worker),
              or none (DNS managed elsewhere in this file or by hand).
    proxied:  for vercel hosting, whether Cloudflare proxies the records. WAF, rate limits,
              bot rules, cache and header rules act only on proxied traffic.
    manage_zone: create the zone here (true) or read an existing one (false).
    sign_in_hosts: hosts that serve a sign-in form and get a Turnstile widget.
    extra_records: any other records, e.g. mail. Values come from the provider that owns them.
  EOT
  type = map(object({
    product       = string
    plan          = optional(string, "pro")
    hosting       = optional(string, "vercel")
    proxied       = optional(bool, false)
    manage_zone   = optional(bool, false)
    sign_in_hosts = optional(list(string), [])
    extra_records = optional(list(object({
      name     = string
      type     = string
      content  = string
      ttl      = optional(number, 1)
      proxied  = optional(bool, false)
      priority = optional(number)
    })), [])
  }))
}

variable "block_ai_crawlers" {
  description = "Block known AI crawlers. Off by default: the marketing sites want to be read and cited by assistants."
  type        = bool
  default     = false
}

variable "platform_workers" {
  description = "Platform Workers and the admetos.org host each answers on (Workers custom domains)."
  type        = map(string)
  default = {
    "accounts.admetos.org"    = "admetos-accounts"
    "billing.admetos.org"     = "admetos-billing"
    "cards.admetos.org"       = "admetos-cards"
    "connections.admetos.org" = "admetos-connections"
    "drive.admetos.org"       = "admetos-drive"
    "events.admetos.org"      = "admetos-events"
    "mcp.admetos.org"         = "admetos-mcp"
    "messaging.admetos.org"   = "admetos-messaging"
    "research.admetos.org"    = "admetos-research"
    "app.admetos.org"         = "admetos-web"
  }
}

variable "r2_buckets" {
  # Drive's only: collab keeps no files (comments link Drive files by URN, apps/collab/wrangler.toml).
  description = "R2 buckets for files. Drive's names match apps/drive/wrangler.toml."
  type        = map(string)
  default = {
    "admetos-drive"         = "enam"
    "admetos-drive-preview" = "enam"
  }
}
