module "zone" {
  source   = "./modules/zone"
  for_each = var.domains

  account_id        = var.account_id
  domain            = each.key
  product           = each.value.product
  plan              = each.value.plan
  hosting           = each.value.hosting
  proxied           = each.value.proxied
  manage_zone       = each.value.manage_zone
  extra_records     = each.value.extra_records
  block_ai_crawlers = var.block_ai_crawlers
}

# Turnstile on every sign-in form. One widget per domain, covering its sign-in hosts.
# The site key goes to the app's public config; the secret to Doppler (see the runbook).
resource "cloudflare_turnstile_widget" "sign_in" {
  for_each   = { for d, v in var.domains : d => v if length(v.sign_in_hosts) > 0 }
  account_id = var.account_id
  name       = "${each.value.product} sign-in"
  domains    = each.value.sign_in_hosts
  mode       = "managed"
  region     = "world"
}

# Files: R2, one bucket per environment.
resource "cloudflare_r2_bucket" "files" {
  for_each   = var.r2_buckets
  account_id = var.account_id
  name       = each.key
  location   = each.value
}

# Platform Workers answer on their own admetos.org hosts. Cloudflare creates the
# proxied DNS record and certificate for each custom domain.
resource "cloudflare_workers_custom_domain" "platform" {
  for_each    = var.platform_workers
  account_id  = var.account_id
  zone_id     = module.zone["admetos.org"].zone_id
  hostname    = each.key
  service     = each.value
  environment = "production"
}
