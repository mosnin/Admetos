output "zones" {
  description = "Zone id and the name servers to set at each registrar."
  value       = { for d, m in module.zone : d => { zone_id = m.zone_id, name_servers = m.name_servers } }
}

output "turnstile_site_keys" {
  description = "Public site keys, one per product. Safe to ship to the browser."
  value       = { for d, w in cloudflare_turnstile_widget.sign_in : d => w.sitekey }
}

output "turnstile_secrets" {
  description = "Server-side secrets. Copy each into the product's Doppler project as TURNSTILE_SECRET_KEY, then never print them again."
  value       = { for d, w in cloudflare_turnstile_widget.sign_in : d => w.secret }
  sensitive   = true
}

output "r2_buckets" {
  value = keys(cloudflare_r2_bucket.files)
}
