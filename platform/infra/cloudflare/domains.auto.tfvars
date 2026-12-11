# Every product domain found in the repositories' configs and docs (2026-12-11).
# Hosting follows where each app is deployed today; flip `hosting` to "edge" when a
# brand moves behind the admetos-edge Worker (ADR 0008, 0021). Plans are a choice:
# "pro" is the floor that turns on the managed WAF, OWASP and Super Bot Fight Mode.
# Podium and Pipes have no domain in their repositories yet; add them here when they do.
domains = {
  "admetos.org" = {
    product       = "Admetos"
    plan          = "pro"
    hosting       = "vercel"
    sign_in_hosts = ["accounts.admetos.org", "app.admetos.org"]
  }
  "operate.to" = {
    product       = "Operate"
    hosting       = "vercel"
    sign_in_hosts = ["operate.to"]
  }
  "companyos.sh" = {
    product       = "Company OS"
    hosting       = "vercel"
    sign_in_hosts = ["companyos.sh"]
  }
  "govern.sh" = {
    product       = "Govern"
    hosting       = "vercel"
    sign_in_hosts = ["govern.sh"]
  }
  "glove.so" = {
    product       = "Glove"
    hosting       = "vercel"
    sign_in_hosts = ["glove.so"]
  }
  "symbolic.sh" = {
    product       = "Symbolic"
    hosting       = "vercel"
    sign_in_hosts = ["symbolic.sh"]
  }
  "stored.to" = {
    product       = "Stored"
    hosting       = "vercel"
    sign_in_hosts = ["stored.to"]
  }
  "tellme.sh" = {
    product       = "TellMe"
    hosting       = "vercel"
    sign_in_hosts = ["tellme.sh"]
  }
  "marketer.sh" = {
    product       = "Marketer"
    hosting       = "vercel"
    sign_in_hosts = ["marketer.sh"]
  }
  "cadre.to" = {
    product       = "Cadre"
    hosting       = "vercel"
    sign_in_hosts = ["cadre.to"]
  }
  "tryscalar.xyz" = {
    product       = "Scalar"
    hosting       = "vercel"
    sign_in_hosts = ["tryscalar.xyz"]
  }
  "poggle.xyz" = {
    product       = "Poggle"
    hosting       = "vercel"
    sign_in_hosts = ["poggle.xyz"]
  }
}
