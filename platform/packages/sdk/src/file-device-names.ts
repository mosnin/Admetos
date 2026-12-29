/** Keep folder sync and the desktop reader consistent on Windows, macOS and Linux. */
const system =
  /^(?:node_modules|__macosx|thumbs\.db|desktop\.ini|__pycache__|\$recycle\.bin|system volume information|lost\+found|autorun\.inf)$/i;
const secret = /^(?:id_(?:rsa|dsa|ecdsa|ed25519)(?:\..*)?|credentials(?:\.json)?|secrets?\.env|.*\.(?:pfx|p12|key|pem|kdbx|keystore))$/i;
const reserved = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;
const launcher =
  /\.(?:lnk|url|webloc|desktop|app|application|scf|pif|exe|cmd|bat|com|msi|vbs|vbe|ps1|wsf|jar|reg|scr|dll|hta|wsh|crx|dmg|pkg)$/i;

export function privateDeviceName(part: string) {
  return part.startsWith(".") || part.startsWith("~$") || system.test(part) || secret.test(part);
}
export function launcherName(part: string) {
  return launcher.test(part);
}
export function portableDeviceName(part: string) {
  return (
    part.length > 0 &&
    part === part.trim() &&
    !part.endsWith(".") &&
    new TextEncoder().encode(part).length <= 255 &&
    !reserved.test(part) &&
    !/[\u0000-\u001f\u007f/?*:|"<>\\\u202a-\u202e\u2066-\u2069\u200b\ufeff\ufffe\uffff\ud800-\udfff]/u.test(part)
  );
}
