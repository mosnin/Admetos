// Independent streaming census of the ASCII population in geometry.mjs.
// Output two raw little-endian uint32 histograms on stdout, for the Python verifier.
#include <algorithm>
#include <charconv>
#include <cstdint>
#include <cstdio>
#include <string_view>
#include <vector>

struct Lanes {
  uint32_t a = 2166136261u, b = 16777619u;

  void append(char c) {
    a = (a ^ static_cast<uint8_t>(c)) * 16777619u;
    b = (b ^ static_cast<uint8_t>(c)) * 1540483477u;
  }
  uint32_t home() const {
    uint32_t x = a ^ ((b << 13u) | (b >> 19u));
    x = (x ^ (x >> 16u)) * 2246822507u;
    x = (x ^ (x >> 13u)) * 3266489909u;
    return (x ^ (x >> 16u)) >> 8u;
  }
};

int main() {
  const uint32_t one = 1;
  if (*reinterpret_cast<const unsigned char*>(&one) != 1) return 2;
  std::vector<uint32_t> all(1u << 24), popular(1u << 24);
  Lanes prefix;
  for (char c : std::string_view(R"(["org_example1","urn:admetos:demo:profile:)")) prefix.append(c);
  for (uint32_t i = 0; i < 1'000'000'000u; ++i) {
    Lanes point = prefix;
    char digits[10];
    const auto end = std::to_chars(digits, digits + sizeof digits, i);
    if (end.ec != std::errc{}) return 3;
    for (auto p = digits; p != end.ptr; ++p) point.append(*p);
    point.append('"');
    point.append(']');
    const auto home = point.home();
    ++all[home];
    if (i < 1'000'000u) ++popular[home];
  }
  for (const auto* counts : {&all, &popular}) {
    if (std::fwrite(counts->data(), sizeof(uint32_t), counts->size(), stdout) != counts->size()) return 4;
  }
}
