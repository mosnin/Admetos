locals {
  paid     = var.plan != "free"
  business = contains(["business", "enterprise"], var.plan)

  # Paths that sign people in or hand out tokens, across the products' auth stacks
  # (Better Auth, Clerk, NextAuth, Admetos OIDC, the OAuth servers, device login).
  auth_prefixes = [
    "/api/auth", "/auth", "/oauth", "/oauth2", "/api/oauth", "/sign-in", "/sign-up",
    "/signin", "/signup", "/login", "/register", "/device", "/token", "/v1/token",
    "/api/admetos", "/forgot-password", "/reset-password", "/verify",
  ]
  # Machine paths: APIs, MCP endpoints and webhooks.
  api_prefixes = ["/api/", "/v1/", "/mcp", "/webhooks", "/admetos/events"]

  auth_expr = join(" or ", [for p in local.auth_prefixes : "starts_with(http.request.uri.path, \"${p}\")"])
  api_expr  = join(" or ", [for p in local.api_prefixes : "starts_with(http.request.uri.path, \"${p}\")"])

  settings = {
    ssl                      = "strict"
    always_use_https         = "on"
    automatic_https_rewrites = "on"
    min_tls_version          = "1.2"
    tls_1_3                  = "on"
    opportunistic_encryption = "on"
    http3                    = "on"
    "0rtt"                   = "off" # replayable early data is not worth it on auth paths
    ipv6                     = "on"
    websockets               = "on" # Podium calls and collab rooms
    browser_check            = "on"
    security_level           = "medium"
    email_obfuscation        = "off" # rewrites HTML; products render their own
    rocket_loader            = "off" # rewrites scripts and breaks CSP nonces
    always_online            = "off"
  }
}

# ---- the zone ----------------------------------------------------------------

resource "cloudflare_zone" "this" {
  count   = var.manage_zone ? 1 : 0
  account = { id = var.account_id }
  name    = var.domain
  type    = "full"
}

data "cloudflare_zone" "existing" {
  count  = var.manage_zone ? 0 : 1
  filter = { name = var.domain }
}

locals {
  zone_id      = var.manage_zone ? cloudflare_zone.this[0].id : data.cloudflare_zone.existing[0].zone_id
  name_servers = var.manage_zone ? cloudflare_zone.this[0].name_servers : data.cloudflare_zone.existing[0].name_servers
}

resource "cloudflare_zone_dnssec" "this" {
  zone_id = local.zone_id
  status  = "active"
}

resource "cloudflare_zone_setting" "this" {
  for_each   = local.settings
  zone_id    = local.zone_id
  setting_id = each.key
  value      = each.value
}

# ---- DNS -------------------------------------------------------------------------

# Vercel's documented records for a custom domain: apex A 76.76.21.21, www CNAME cname.vercel-dns.com.
# Vercel recommends DNS only; set proxied = true for the domain to put the WAF in front,
# with SSL "strict" (set above) so Vercel's certificate is still checked.
resource "cloudflare_dns_record" "vercel_apex" {
  count   = var.hosting == "vercel" ? 1 : 0
  zone_id = local.zone_id
  name    = var.domain
  type    = "A"
  content = "76.76.21.21"
  ttl     = 1
  proxied = var.proxied
  comment = "${var.product} on Vercel"
}

resource "cloudflare_dns_record" "vercel_www" {
  count   = var.hosting == "vercel" ? 1 : 0
  zone_id = local.zone_id
  name    = "www.${var.domain}"
  type    = "CNAME"
  content = "cname.vercel-dns.com"
  ttl     = 1
  proxied = var.proxied
  comment = "${var.product} on Vercel"
}

# Edge hosting: the apex and www are proxied placeholders (100:: is discard) and the
# admetos-edge Worker answers every request, proxying to the product's origin by ROUTES.
resource "cloudflare_dns_record" "edge" {
  for_each = var.hosting == "edge" ? toset([var.domain, "www.${var.domain}", "docs.${var.domain}", "help.${var.domain}"]) : toset([])
  zone_id  = local.zone_id
  name     = each.key
  type     = "AAAA"
  content  = "100::"
  ttl      = 1
  proxied  = true
  comment  = "${var.product} behind admetos-edge"
}

resource "cloudflare_workers_route" "edge" {
  for_each = var.hosting == "edge" ? toset([var.domain, "www.${var.domain}", "docs.${var.domain}", "help.${var.domain}"]) : toset([])
  zone_id  = local.zone_id
  pattern  = "${each.key}/*"
  script   = var.edge_worker
}

resource "cloudflare_dns_record" "extra" {
  for_each = { for r in var.extra_records : "${r.type}:${r.name}:${r.content}" => r }
  zone_id  = local.zone_id
  name     = each.value.name
  type     = each.value.type
  content  = each.value.content
  ttl      = each.value.ttl
  proxied  = each.value.proxied
  priority = each.value.priority
}

# ---- WAF -------------------------------------------------------------------------

# Cloudflare Managed Ruleset and the OWASP Core Ruleset (Pro and above; Free zones get
# Cloudflare's free managed ruleset automatically). OWASP blocks at anomaly score 40,
# the medium threshold, so ordinary forms do not trip it.
resource "cloudflare_ruleset" "managed_waf" {
  count       = local.paid ? 1 : 0
  zone_id     = local.zone_id
  name        = "Managed WAF"
  description = "Cloudflare managed rules and OWASP for ${var.product}"
  kind        = "zone"
  phase       = "http_request_firewall_managed"
  rules = [
    {
      description = "Cloudflare Managed Ruleset"
      expression  = "true"
      action      = "execute"
      enabled     = true
      action_parameters = {
        id = "efb7b8c949ac4650a09736fc376e9aee"
      }
    },
    {
      description = "OWASP Core Ruleset"
      expression  = "true"
      action      = "execute"
      enabled     = true
      action_parameters = {
        id = "4814384a9e5d4991b9815dcfc25d2f1f"
        overrides = {
          rules = [
            {
              id              = "6179ae15870a4bb7b2d480d4843b323c" # anomaly score
              action          = "block"
              score_threshold = 40
            },
          ]
        }
      }
    },
  ]
}

# Leaked credentials detection: flags sign-ins that use a password known to be breached.
resource "cloudflare_leaked_credential_check" "this" {
  zone_id = local.zone_id
  enabled = true
}

# Our own rules: refuse scanners probing for files no product serves, and challenge
# sign-in posts that carry a known-leaked password.
resource "cloudflare_ruleset" "custom_waf" {
  zone_id     = local.zone_id
  name        = "Custom WAF"
  description = "Probe blocking and leaked-password challenges for ${var.product}"
  kind        = "zone"
  phase       = "http_request_firewall_custom"
  rules = concat(local.paid ? [
    {
      description = "Machine paths (APIs, MCP, webhooks) skip Super Bot Fight Mode"
      expression  = local.api_expr
      action      = "skip"
      enabled     = true
      action_parameters = {
        phases = ["http_request_sbfm"]
      }
    },
    ] : [], [
    {
      description = "Block probes for files no product serves"
      expression  = "starts_with(http.request.uri.path, \"/.env\") or starts_with(http.request.uri.path, \"/.git\") or starts_with(http.request.uri.path, \"/wp-\") or ends_with(http.request.uri.path, \".php\") or starts_with(http.request.uri.path, \"/.aws\") or starts_with(http.request.uri.path, \"/.ssh\")"
      action      = "block"
      enabled     = true
    },
    {
      description = "Challenge a sign-in that uses a leaked password"
      expression  = "cf.waf.credential_check.password_leaked and http.request.method eq \"POST\" and (${local.auth_expr})"
      action      = "managed_challenge"
      enabled     = true
    },
  ])
}

# ---- rate limiting -----------------------------------------------------------------

# The edge layer of ADR 0062: per address, before a request reaches a product. The
# products keep their own per-principal limits; these only stop floods. Free zones get
# one 10-second rule on sign-in paths, as the plan allows.
resource "cloudflare_ruleset" "rate_limits" {
  zone_id     = local.zone_id
  name        = "Rate limits"
  description = "Sign-in and API floods for ${var.product}"
  kind        = "zone"
  phase       = "http_ratelimit"
  rules = concat(
    [
      {
        description = "Sign-in and token paths"
        expression  = "http.request.method eq \"POST\" and (${local.auth_expr})"
        action      = "block"
        enabled     = true
        ratelimit = {
          characteristics     = ["cf.colo.id", "ip.src"]
          period              = local.paid ? 60 : 10
          requests_per_period = local.paid ? 30 : 5
          mitigation_timeout  = local.paid ? 60 : 10
        }
      },
    ],
    local.paid ? [
      {
        description = "APIs, MCP and webhooks"
        expression  = local.api_expr
        action      = "block"
        enabled     = true
        ratelimit = {
          characteristics     = ["cf.colo.id", "ip.src"]
          period              = 60
          requests_per_period = 600
          mitigation_timeout  = 60
        }
      },
    ] : [],
  )
}

# ---- bots ----------------------------------------------------------------------------

# Free: Bot Fight Mode. Pro: Super Bot Fight Mode blocks definitely automated traffic;
# Business adds a challenge for likely automated. Verified bots (search, uptime) pass.
# API, MCP and webhook paths are machine traffic by design: Super Bot Fight Mode skips
# them through the skip rule in the custom WAF ruleset, so agents and webhook senders are
# never challenged.
resource "cloudflare_bot_management" "this" {
  zone_id                         = local.zone_id
  fight_mode                      = local.paid ? false : true
  enable_js                       = true
  ai_bots_protection              = var.block_ai_crawlers ? "block" : "disabled"
  sbfm_definitely_automated       = local.paid ? "block" : null
  sbfm_likely_automated           = local.business ? "managed_challenge" : null
  sbfm_verified_bots              = local.paid ? "allow" : null
  sbfm_static_resource_protection = local.paid ? false : null
}

# ---- cache -----------------------------------------------------------------------------

resource "cloudflare_ruleset" "cache" {
  zone_id     = local.zone_id
  name        = "Cache rules"
  description = "Hashed assets cached for a year; dynamic paths never cached"
  kind        = "zone"
  phase       = "http_request_cache_settings"
  rules = [
    {
      description = "Never cache sign-in, APIs, MCP or webhooks"
      expression  = "(${local.auth_expr}) or (${local.api_expr})"
      action      = "set_cache_settings"
      enabled     = true
      action_parameters = {
        cache = false
      }
    },
    {
      description = "Content-hashed build assets"
      expression  = "starts_with(http.request.uri.path, \"/_next/static/\") or starts_with(http.request.uri.path, \"/assets/\") or starts_with(http.request.uri.path, \"/_astro/\")"
      action      = "set_cache_settings"
      enabled     = true
      action_parameters = {
        cache = true
        edge_ttl = {
          mode    = "override_origin"
          default = 31536000
        }
        browser_ttl = {
          mode = "respect_origin"
        }
      }
    },
    {
      description = "Fonts and images follow the origin's cache headers"
      expression  = "http.request.uri.path.extension in {\"woff2\" \"woff\" \"png\" \"jpg\" \"jpeg\" \"webp\" \"avif\" \"svg\" \"ico\"}"
      action      = "set_cache_settings"
      enabled     = true
      action_parameters = {
        cache = true
        edge_ttl = {
          mode = "respect_origin"
        }
      }
    },
  ]
}

# ---- security headers --------------------------------------------------------------------

# ADR 0021 on the zone: fill a missing header, never replace one a product set, and never
# add a CSP or Permissions-Policy (each product tunes its own).
resource "cloudflare_ruleset" "headers" {
  zone_id     = local.zone_id
  name        = "Security headers"
  description = "Fill missing security headers for ${var.product}"
  kind        = "zone"
  phase       = "http_response_headers_transform"
  rules = [
    {
      description = "HSTS when the product sent none"
      expression  = "not any(http.response.headers.names[*] == \"strict-transport-security\")"
      action      = "rewrite"
      enabled     = true
      action_parameters = {
        headers = {
          "Strict-Transport-Security" = { operation = "set", value = "max-age=63072000; includeSubDomains; preload" }
        }
      }
    },
    {
      description = "nosniff when missing"
      expression  = "not any(http.response.headers.names[*] == \"x-content-type-options\")"
      action      = "rewrite"
      enabled     = true
      action_parameters = {
        headers = {
          "X-Content-Type-Options" = { operation = "set", value = "nosniff" }
        }
      }
    },
    {
      description = "Referrer-Policy when missing"
      expression  = "not any(http.response.headers.names[*] == \"referrer-policy\")"
      action      = "rewrite"
      enabled     = true
      action_parameters = {
        headers = {
          "Referrer-Policy" = { operation = "set", value = "strict-origin-when-cross-origin" }
        }
      }
    },
    {
      description = "Do not advertise the server stack"
      expression  = "true"
      action      = "rewrite"
      enabled     = true
      action_parameters = {
        headers = {
          "X-Powered-By" = { operation = "remove" }
        }
      }
    },
  ]
}
