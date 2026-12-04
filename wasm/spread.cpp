// 地表火传播的数值核心。浏览器提供网格采样、观测种子和边封闭时间。
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <limits>
#include <span>

// 仅调用方显式提供自定义速率时，才通过这个导入函数调用 JavaScript。
extern "C" __attribute__((import_module("env"), import_name("custom_rate")))
double custom_rate(double fuel, double grade);

namespace {
constexpr int kDirections = 8;
constexpr int kDx[kDirections] = {1, 1, 0, -1, -1, -1, 0, 1};
constexpr int kDy[kDirections] = {0, 1, 1, 1, 0, -1, -1, -1};
constexpr double kDiagonal = 1.4142135623730951;
constexpr double kMaxGrade = 1.7320508075688767;  // tan(60°)
constexpr double kPi = 3.14159265358979323846;
constexpr double kInfinity = std::numeric_limits<double>::infinity();

double distance(int direction) {
  return direction % 2 ? kDiagonal : 1.0;
}

// 无风速率的单位为 m/min。正坡度表示上坡，负坡度表示下坡。
double empirical_rate(double fuel, double grade) {
  const double signed_power = std::copysign(std::pow(std::abs(grade), 1.2), grade);
  return 1.4 * fuel * std::exp(3.533 * signed_power);
}

bool passable(int cell, const double* elevations, const double* fuels) {
  return fuels[cell] > 0 && std::isfinite(fuels[cell]) && std::isfinite(elevations[cell]);
}

// 每个天气段在内存中依次记录结束分钟、方位角、km/h、相对湿度和气温。
constexpr int kPhaseFields = 5;
struct WeatherFactors {
  double until;
  double multiplier[kDirections];
};
static_assert(sizeof(WeatherFactors) == 9 * sizeof(double));

// 主情景外再以风向、风速和湿度扰动生成四组边界情景。
constexpr double kVariants[5][3] = {{0, 0, 0}, {-20, -6, 8}, {20, -6, 8}, {-20, 6, -8}, {20, 6, -8}};

void weather_factors(const double* phases, int variant, std::span<WeatherFactors> factors) {
  const auto& [turn, wind_shift, humidity_shift] = kVariants[variant];
  for (auto& phase : factors) {
    const auto until = phases[0];
    const auto azimuth = (phases[1] + turn) * kPi / 180;
    const auto speed = std::clamp(phases[2] + wind_shift, 0.0, 100.0) / 3.6;
    const auto humidity = std::clamp(phases[3] + humidity_shift, 0.0, 100.0);
    const auto drying = (35 - humidity) * .018 + std::clamp(phases[4] - 24, -40.0, 40.0) * .018;
    const auto east = std::sin(azimuth);
    const auto north = std::cos(azimuth);
    phase.until = until;
    for (int d = 0; d < kDirections; ++d) {
      const auto along = speed * (kDx[d] * east - kDy[d] * north) / distance(d);
      phase.multiplier[d] = std::exp(.1783 * along + drying);
    }
    phases += kPhaseFields;
  }
}

// 跨越天气变更点时，按旧风况扣除已完成的传播量，再按新风况推进。
double finish_edge(double start, double work, int direction, std::span<const WeatherFactors> phases,
                   std::size_t phase) {
  for (; phase < phases.size(); ++phase) {
    const auto& weather = phases[phase];
    const auto factor = weather.multiplier[direction];
    const auto finish = start + work / factor;
    if (finish <= weather.until) return finish;
    work -= (weather.until - start) * factor;
    start = weather.until;
  }
  return kInfinity;
}

struct Visit {
  int32_t cell;
  double time;
  bool operator<(const Visit& other) const { return time > other.time; }
};
static_assert(sizeof(Visit) == 2 * sizeof(double));

void solve_arrival(int size, const int32_t* targets, const double* edge_times, const int32_t* seeds,
                   int seed_count, std::span<const WeatherFactors> phases, double rate_scale,
                   double cutoff, const double* closures, double* arrival, Visit* queue) {
  std::fill_n(arrival, size, kInfinity);
  for (int i = 0; i < seed_count; ++i) arrival[seeds[i]] = 0;

  // 观测内部已经过火，从能够越过观测边界的种子开始扩展。
  // 每个种子和每条出边至多入堆一次。调用方为这些候选预留连续空间。
  auto* end = queue;
  const auto push = [&](Visit visit) {
    *end++ = visit;
    std::push_heap(queue, end);
  };
  for (int i = 0; i < seed_count; ++i) {
    const auto cell = seeds[i];
    const auto* adjacent = targets + cell * kDirections;
    if (std::any_of(adjacent, adjacent + kDirections, [&](int32_t next) { return next >= 0 && arrival[next] != 0; })) {
      push({cell, 0});
    }
  }

  // 出堆时间单调递增，因此天气段索引也只需向前扫描。
  std::size_t phase = 0;
  while (end != queue) {
    std::pop_heap(queue, end);
    const auto [cell, time] = *--end;
    if (time != arrival[cell]) continue;
    while (phase + 1 < phases.size() && time >= phases[phase].until) ++phase;
    for (int d = 0; d < kDirections; ++d) {
      const auto edge = cell * kDirections + d;
      const auto next = targets[edge];
      if (next < 0 || arrival[next] <= time) continue;
      const auto candidate = finish_edge(time, edge_times[edge] / rate_scale, d, phases, phase);
      // 截止分钟可计入到达。阻隔生效当刻起，这条边停止传火。
      if (candidate < arrival[next] && candidate <= cutoff && (!closures || candidate < closures[edge])) {
        arrival[next] = candidate;
        push({next, candidate});
      }
    }
  }
}
}  // namespace

// 构建八邻域有向图，边耗时按两端各传播半格计算。斜向传播须同时满足两侧可通行。
extern "C" void build_landscape(int width, int height, double meters_per_cell,
                                 const double* elevations, const double* fuels, const double* banks,
                                 int use_custom_rate, int32_t* targets, double* edge_times) {
  const int size = width * height;
  std::fill_n(targets, size * kDirections, -1);
  std::fill_n(edge_times, size * kDirections, 0.0);
  const auto rate = use_custom_rate ? custom_rate : empirical_rate;
  for (int cell = 0; cell < size; ++cell) {
    if (!passable(cell, elevations, fuels)) continue;
    const int col = cell % width;
    const int row = cell / width;
    const auto reachable = [&](int next) {
      return passable(next, elevations, fuels) && !(banks && banks[cell] * banks[next] < 0);
    };
    for (int d = 0; d < kDirections; ++d) {
      const int x = col + kDx[d];
      const int y = row + kDy[d];
      if (x < 0 || x >= width || y < 0 || y >= height) continue;
      const int next = y * width + x;
      if (!reachable(next)) continue;
      if (kDx[d] && kDy[d] && (!reachable(row * width + x) || !reachable(y * width + col))) continue;

      const auto meters = distance(d) * meters_per_cell;
      const auto grade = std::clamp((elevations[next] - elevations[cell]) / meters, -kMaxGrade, kMaxGrade);
      const auto departure = rate(fuels[cell], grade);
      const auto arrival = rate(fuels[next], grade);
      if (departure <= 0 || arrival <= 0 || !std::isfinite(departure) || !std::isfinite(arrival)) continue;
      const auto edge = cell * kDirections + d;
      targets[edge] = next;
      edge_times[edge] = meters / 2 * (1 / departure + 1 / arrival);
    }
  }
}

// 每组情景输出 size 个到达分钟。五情景推演在最后追加逐格最早到达时间。
extern "C" void solve_spread(int size, const int32_t* targets, const double* edge_times,
                              const int32_t* seeds, int seed_count, const double* phases, int phase_count,
                              double rate_scale, double cutoff, const double* closures,
                              int scenario_count, double* output, WeatherFactors* weather, Visit* queue) {
  const std::span factors(weather, static_cast<std::size_t>(phase_count));
  for (int scenario = 0; scenario < scenario_count; ++scenario) {
    weather_factors(phases, scenario, factors);
    solve_arrival(size, targets, edge_times, seeds, seed_count, factors, rate_scale,
                  cutoff, closures, output + scenario * size, queue);
  }
  if (scenario_count > 1) {
    auto* earliest = output + scenario_count * size;
    std::copy_n(output, size, earliest);
    for (int scenario = 1; scenario < scenario_count; ++scenario) {
      const auto* arrivals = output + scenario * size;
      std::transform(earliest, earliest + size, arrivals, earliest,
                     [](double a, double b) { return std::min(a, b); });
    }
  }
}
