# 临汾底图资源

- 省级卫星影像、高程以及提取临汾边界所用的山西行政区数据来自本机 `Firewild/assets/maps`。临汾西部林区的局部影像、高程和道路来自本机 `Firewild-Linfen/assets/maps`。
- 卫星影像为 EOxCloudless by EOX IT Services GmbH，含修改后的 Copernicus Sentinel 2016 和 2017 数据，CC BY 4.0。城区补充影像 `linfen-city.jpg` 为 WMS 的临汾城区裁切图。[影像来源](https://cloudless.eox.at/) · [许可证](https://creativecommons.org/licenses/by/4.0/)
- `maps/linfen-tiles/{z}/{x}/{y}.jpg` 来自 EOX 公共 WMS 的 `s2cloudless` 图层，使用 EPSG:4326，覆盖东经 110.31°–112.65°、北纬 35.32°–37.00°。目录包含 0–2 级共 21 张 1024 × 1024 瓦片，列号由西向东，行号由北向南。Cesium 按视野从本地加载，西部林区和城区保留更精细的影像。
- 临汾全市离线底图最细约 46–52 米/像素，西部林区约 12 米/像素，城区约 19 米/像素。联网时，Cesium 加载 [EOX 在线 WMTS](https://maps.eox.at/) 至 Web Mercator 第 14 级。Sentinel‑2 的可见光原始采样为约 10 米/像素。
- 如有临汾高清影像，可在 `maps/linfen-imagery.json` 配置瓦片 URL、实际提供的最高层级（15–21）和署名 `credit`。URL 使用 Web Mercator XYZ 坐标，包含 `{z}`、`{x}`、`{y}`。站内路径相对于 `assets/maps/`，外部服务需支持跨域加载。Cesium 将优先渲染该图层，由低层影像填补超出源覆盖范围的区域。镜头缩放与影像层级分开，三维相机可接近当前对焦点至约 25 米。
- `*.i16` 为 513 × 513 小端有符号 16 位栅格，单位为米。来自 Mapzen Terrarium 数据，含 USGS GMTED2010 和 SRTM。[高程数据来源](https://registry.opendata.aws/terrain-tiles/)
- `maps/linfen-landcover.png` 保存 ESA WorldCover 2021 v200 的原始地类编码，裁切并降采样至约 100 米，覆盖临汾及其推演缓冲区。坐标范围见同名 JSON。来源 © ESA WorldCover project / Contains modified Copernicus Sentinel data (2021) processed by ESA WorldCover consortium，CC BY 4.0。[数据与署名](https://esa-worldcover.org/en/data-access)
- 如需重新生成地类栅格，使用安装了 rasterio、NumPy 和 Pillow 的 Python 运行 `scripts/prepare_landcover.py`。地类至相对传播速率的初始映射在 `spread.js` 中。
- 西部林区路网来自 OpenStreetMap，© OpenStreetMap contributors，ODbL 1.0。[来源与授权](https://www.openstreetmap.org/copyright)
- `maps/linfen-corridor-roads.json` 从 `Firewild/assets/maps/shanxi-roads.json` 裁出临汾演练机场周边的 OSM 道路，供机场总览显示。消防车寻路继续使用保留节点拓扑的西部林区路网。
- `models/uav.glb` 和 `models/animated_agricultural_drone.glb` 来自用户提供的模型，用于小型巡检机与大型投放机。两种模型均播放原有旋翼动画。
- `models/firetruck.glb` 是用户资源目录中的 Kenney Car Kit 消防车，采用 CC0 许可。[模型包](https://kenney.nl/assets/car-kit)
- `linfen-file.js` 由同目录的局部影像、DEM 和道路生成，用于双击页面时的离线二维预览。

三维演示依赖本地 HTTP 服务加载 Cesium 的 Worker 和 Three.js ES 模块。在项目目录运行 `python3 -m http.server 8768 --bind 127.0.0.1`，访问 [临汾三维工作台](http://127.0.0.1:8768/)。渲染使用 2 倍高程，地形剖面和火势模型读取未经夸张的 DEM。底图为实际地理数据，火线与关注区为演练标注。

## 火势求解器构建

工作台、预测和简报页面通过 `spread-wasm.js` 加载 `wasm/spread.wasm`。直接打开 HTML 时，加载由相同二进制生成的 `wasm/spread-file.js`。部署静态页面时一并发布这些运行文件。C++ 源码和构建脚本供开发使用，页面不会请求它们。

修改 `wasm/spread.cpp` 后，在项目根目录用 Node.js 和 WASI SDK 34 重建。[WASI SDK 发布页](https://github.com/WebAssembly/wasi-sdk/releases/tag/wasi-sdk-34)

```sh
WASI_SDK_PATH=/path/to/wasi-sdk node scripts/build-spread-wasm.cjs
node --test tests/*.cjs
```
