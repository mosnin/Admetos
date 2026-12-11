# Cloudflare for every Admetos product domain. Nothing here is applied by CI;
# see docs/runbooks/cloudflare.md. Written for the Cloudflare provider v5.
terraform {
  required_version = ">= 1.6"
  required_providers {
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "~> 5.0"
    }
  }
  # State holds Turnstile secrets: keep it in a private, encrypted backend.
  # Example (R2 through the S3 backend), filled in at `terraform init -backend-config=...`:
  # backend "s3" {}
}

# The token comes from CLOUDFLARE_API_TOKEN (Doppler project admetos-infra).
provider "cloudflare" {}
