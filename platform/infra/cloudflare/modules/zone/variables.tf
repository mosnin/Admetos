variable "account_id" { type = string }
variable "domain" { type = string }
variable "product" { type = string }
variable "plan" {
  type = string
  validation {
    condition     = contains(["free", "pro", "business", "enterprise"], var.plan)
    error_message = "plan is free, pro, business or enterprise."
  }
}
variable "hosting" {
  type = string
  validation {
    condition     = contains(["vercel", "edge", "none"], var.hosting)
    error_message = "hosting is vercel, edge or none."
  }
}
variable "proxied" { type = bool }
variable "manage_zone" { type = bool }
variable "block_ai_crawlers" { type = bool }
variable "extra_records" {
  type = list(object({
    name     = string
    type     = string
    content  = string
    ttl      = optional(number, 1)
    proxied  = optional(bool, false)
    priority = optional(number)
  }))
}
variable "edge_worker" {
  description = "The Worker that fronts a brand apex in edge hosting (apps/edge)."
  type        = string
  default     = "admetos-edge"
}
