export function isValidName(name: string) {
  const n = name.trim();
  return n.length > 0 && name.length <= 255 && n !== "." && n !== ".." && !/[/\\]|[^ -~\u0080-\uffff]/.test(name);
}

export const displayBytes = (value: number) => {
  const unit = Math.min(4, Math.max(0, Math.floor(Math.log2(Math.max(value, 1)) / 10)));
  const digits = unit === 0 ? 0 : value / 1024 ** unit < 10 ? 2 : 1;
  return Number((value / 1024 ** unit).toFixed(digits)) + " " + ["B", "KiB", "MiB", "GiB", "TiB"][unit];
};
