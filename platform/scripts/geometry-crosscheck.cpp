// Independent streaming census of the ASCII population in geometry.mjs.
// Default output: two raw little-endian uint32 histograms for the Python verifier.
// --detail takes one byte per home on stdin and emits matching (home, profile) pairs.
// --dispersed emits 4096 group counts, one different workspace per profile.
// --locality emits two directory histograms followed by two 4096 x 4096 lookup matrices.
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

static Lanes prefix(std::string_view text) {
  Lanes lanes;
  for (char c : text) lanes.append(c);
  return lanes;
}

static void padded(Lanes& lanes, uint32_t value, unsigned base, unsigned width) {
  char bytes[16];
  for (unsigned k=width; k>0u; value/=base) bytes[--k] = "0123456789abcdef"[value%base];
  for (unsigned k=0; k<width; ++k) lanes.append(bytes[k]);
}

// As in the worker, first turn a private kind/id pair into a principal
// subject, then apply full workspace and URN placement to that subject.
static uint32_t directory(Lanes identity) {
  identity.append('"');
  identity.append(']');
  static const auto start = prefix(R"(["org_example1","urn:admetos:demo:principal:)");
  auto point = start;
  padded(point,identity.a,16,8);
  padded(point,identity.b,16,8);
  point.append('"');
  point.append(']');
  return point.home();
}

static int locality(uint32_t population) {
  constexpr unsigned n = 1u<<24;
  std::vector<uint32_t> people(n),agents(n),people_access(n),agent_access(n);
  const auto p=prefix(R"(["person","usr_)");
  const auto a=prefix(R"(["agent","agt_)");
  const auto record=prefix(R"(["org_example1","urn:admetos:demo:profile:)");
  // Descending record numbers and the first record per group encountered
  // from that end. JS visits ascending, including a possible partial group.
  uint32_t agent=0;
  for (uint32_t i=population; i>0;) {
    --i;
    if (i+1==population || i%100==99) {
      auto owner=a;
      padded(owner,i/100,16,16);
      agent=directory(owner);
      ++agents[agent];
    }
    auto user=p;
    padded(user,i,10,9);
    const auto person=directory(user);
    ++people[person];
    auto point=record;
    char digits[10];
    auto end=std::to_chars(digits,digits+sizeof digits,i);
    if (end.ec!=std::errc{}) return 3;
    for (auto d=digits;d<end.ptr;++d) point.append(*d);
    point.append('"');
    point.append(']');
    const auto column=point.home()/4096u;
    ++people_access[4096u*(person/4096u)+column];
    ++agent_access[4096u*(agent/4096u)+column];
  }
  for (const auto* row : {&people,&agents,&people_access,&agent_access})
    if (std::fwrite(row->data(),sizeof(uint32_t),n,stdout)!=n) return 4;
  return 0;
}

int main(int argc, char** argv) {
  uint32_t population = 1'000'000'000u;
  bool detail = false, order = false, dispersed = false, paired = false;
  for (int i=1; i<argc; i++) {
    const std::string_view arg(argv[i]);
    if (arg == "--million") population = 1'000'000u;
    else if (arg == "--five") population = 5u;
    else if (arg == "--locality") paired = true;
    else if (arg == "--detail") detail = true;
    else if (arg == "--order") order = true;
    else if (arg == "--dispersed") dispersed = true;
    else return 1;
  }
  if (int(detail) + int(order) + int(dispersed) + int(paired) > 1 || (population==5 && !paired)) return 1;
  const uint32_t one = 1;
  if (*reinterpret_cast<const unsigned char*>(&one) != 1) return 2;
  if (paired) return locality(population);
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
