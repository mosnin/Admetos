// Independent streaming census of the ASCII population in geometry.mjs.
// Default output: two raw little-endian uint32 histograms for the Python verifier.
// --detail takes one byte per home on stdin and emits matching (home, profile) pairs.
// --dispersed emits 4096 group counts, one different workspace per profile.
// --order takes the first histogram and emits each popular profile's ordinal by id.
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

int main(int argc, char** argv) {
  uint32_t population = 1'000'000'000u;
  bool detail = false, order = false, dispersed = false;
  for (int i=1; i<argc; i++) {
    const std::string_view arg(argv[i]);
    if (arg == "--million") population = 1'000'000u;
    else if (arg == "--detail") detail = true;
    else if (arg == "--order") order = true;
    else if (arg == "--dispersed") dispersed = true;
    else return 1;
  }
  if (int(detail) + int(order) + int(dispersed) > 1) return 1;
  const uint32_t one = 1;
  if (*reinterpret_cast<const unsigned char*>(&one) != 1) return 2;
  if (dispersed) {
    // Traverse by integer id, independently of the ordered JS scan.
    std::vector<uint32_t> groups(4096);
    Lanes open;
    for (char c : std::string_view(R"(["org_)")) open.append(c);
    for (uint32_t id = 0; id < population; ++id) {
      char digits[10];
      const auto end = std::to_chars(digits, digits + sizeof digits, id);
      if (end.ec != std::errc{}) return 3;
      Lanes row = open;
      for (auto d = digits; d != end.ptr; ++d) row.append(*d);
      for (char c : std::string_view(R"(","urn:admetos:demo:profile:)")) row.append(c);
      for (auto d = digits; d != end.ptr; ++d) row.append(*d);
      row.append('"');
      row.append(']');
      ++groups[row.home() >> 12u];
    }
    return std::fwrite(groups.data(), sizeof(uint32_t), groups.size(), stdout) == groups.size() ? 0 : 4;
  }
  const auto entries = detail ? 0u : 1u << 24;
  std::vector<uint32_t> all(entries), popular(entries);
  std::vector<uint8_t> selected(detail ? 1u << 24 : 0u);
  if (detail && std::fread(selected.data(), 1, selected.size(), stdin) != selected.size()) return 5;
  std::vector<uint32_t> ranks(order ? population / 1000 : 0u);
  if (order) {
    if (std::fread(all.data(), sizeof(uint32_t), entries, stdin) != entries) return 5;
    uint32_t offset = 0;
    for (uint32_t h = 0; h < entries; ++h) {
      if (all[h] > population - offset) return 6;
      popular[h] = offset;
      offset += all[h];
      all[h] = offset;
    }
    if (offset != population) return 6;
  }
  Lanes prefix;
  for (char c : std::string_view(R"(["org_example1","urn:admetos:demo:profile:)")) prefix.append(c);
  // For --order enumerate the decimal strings lexicographically. Count
  // occurrences before each popular key without a comparison with any other key.
  uint32_t i = 0;
  for (uint32_t visited = 0; visited < population; ++visited) {
    Lanes point = prefix;
    char digits[10];
    const auto end = std::to_chars(digits, digits + sizeof digits, i);
    if (end.ec != std::errc{}) return 3;
    for (auto p = digits; p != end.ptr; ++p) point.append(*p);
    point.append('"');
    point.append(']');
    const auto home = point.home();
    if (order) {
      if (popular[home] >= all[home]) return 7;
      if (i < ranks.size()) ranks[i] = popular[home];
      ++popular[home];
      if (i && uint64_t(i) * 10 < population) i *= 10;
      else {
        while (i % 10 == 9 || i + 1 == population) i /= 10;
        ++i;
      }
      continue;
    }
    if (detail) {
      if (selected[home]) {
        const uint32_t pair[] = {home, i};
        if (std::fwrite(pair, sizeof(uint32_t), 2, stdout) != 2) return 4;
      }
    } else {
      ++all[home];
      if (i < population / 1000) ++popular[home];
    }
    ++i;
  }
  if (order) {
    if (all != popular) return 7;
    return std::fwrite(ranks.data(), sizeof(uint32_t), ranks.size(), stdout) == ranks.size() ? 0 : 4;
  }
  if (detail) return 0;
  for (const auto* counts : {&all, &popular}) {
    if (std::fwrite(counts->data(), sizeof(uint32_t), counts->size(), stdout) != counts->size()) return 4;
  }
}
