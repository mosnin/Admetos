// Generate one byte per rank. Every neighbor differs in parity and the
// largest possible unit cost is 254. This input tests planner storage.
#include <algorithm>
#include <array>
#include <cstdint>
#include <cstdio>
#include <string_view>

int main(int argc, char** argv) {
  const bool billion = argc == 2 && std::string_view(argv[1]) == "--billion";
  if (argc > 1 && !billion) return 1;
  const uint32_t n = billion ? 1'000'000'000 : 1'000'000;
  std::array<unsigned char, 65536> bytes{};
  for (uint32_t rank = 0; rank < n;) {
    const auto count = std::min<uint32_t>(bytes.size(), n - rank);
    for (uint32_t i = 0; i < count; ++i, ++rank) {
      const uint32_t x = rank * 2654435761u;
      const uint32_t sample = (x ^ (x >> 16)) & 0xffffu;
      bytes[i] = 1 + 2 * (sample % 127u) + (rank & 1u);
    }
    if (std::fwrite(bytes.data(), 1, count, stdout) != count) return 2;
  }
}
