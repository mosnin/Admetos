// Maximum-weight pairing of directory groups with record groups. Input is
// one raw little-endian square matrix, row major uint32, on stdin. Print a
// permutation followed by row and column prices in the maximization dual.
#include <algorithm>
#include <cstdint>
#include <cstdio>
#include <limits>
#include <vector>

using Price = int64_t;
constexpr Price infinity = std::numeric_limits<Price>::max()/4;

int main() {
  const uint32_t one = 1;
  if (*reinterpret_cast<const uint8_t*>(&one) != 1) return 2;
  uint32_t width;
  while (std::fread(&width, sizeof width, 1, stdin) == 1) {
    if (width == 0 || width > 4096) return 3;
    const int n = int(width);
    std::vector<uint32_t> counts(n*n);
    if (std::fread(counts.data(), 4, n*n, stdin) != counts.size()) return 4;
    // One contact is worth more than all possible tie points together.
    auto value = [&](int i, int j) -> Price {
      return Price(counts[(i-1)*n+j-1]) * (n+1) + (i==j);
    };
    // Hungarian shortest augmenting paths on nonnegative lost value.
    // Row and column 0 are internal sentinels. All emitted indexes start at 0.
    std::vector<Price> top(n+1), u(n+1), v(n+1), slack(n+1);
    std::vector<int> holder(n+1), back(n+1), paired(n+1);
    std::vector<bool> used(n+1);
    for (int row=1; row<=n; ++row) {
      for (int col=1; col<=n; ++col) top[row] = std::max(top[row],value(row,col));
      holder[0] = row;
      int j = 0;
      std::fill(slack.begin(),slack.end(),infinity);
      std::fill(used.begin(),used.end(),false);
      do {
        used[j] = true;
        const int i = holder[j];
        int next = -1;
        Price delta = infinity;
        for (int c=1; c<=n; ++c) if (!used[c]) {
          const Price cost = top[i] - value(i,c) - u[i] - v[c];
          if (cost < slack[c]) {
            back[c] = j;
            slack[c] = cost;
          }
          if (next<0 || slack[c] < delta || (slack[c] == delta && holder[c]==0 && holder[next]!=0)) {
            delta = slack[c];
            next = c;
          }
        }
        if (next<1 || delta<0) return 5;
        for (int c=0; c<=n; ++c) {
          if (used[c]) {
            u[holder[c]] += delta;
            v[c] -= delta;
          } else slack[c] -= delta;
        }
        j = next;
      } while (holder[j]);
      do {
        const int previous = back[j];
        holder[j] = holder[previous];
        j = previous;
      } while (j);
    }
    for (int j=1; j<=n; ++j) paired[holder[j]] = j;
    for (int i=1; i<=n; ++i) std::printf("%d %lld %lld\n",paired[i]-1,
        static_cast<long long>(top[i]-u[i]),static_cast<long long>(-v[i]));
    std::fflush(stdout);
  }
  return std::feof(stdin) ? 0 : 6;
}
