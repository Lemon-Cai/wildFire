// 机场服务覆盖与区域道路使用 Cesium 地表图元，随镜头和地形变化。
// 集中维护机场圈线和地面填色，图层状态改变时更新已有图元。
export function createCoverageLayer(C, scene, geography) {
  const outlines = scene.primitives.add(new C.PolylineCollection());
  const circles = new Map();
  const fillColor = C.Color.fromCssColorString('#79cdbc').withAlpha(.15);
  const fillMaterial = C.Material.fromType('Color', { color: fillColor });
  let fill;
  let style;

  // 按机场坐标和半径计算边圈，同时为支持材质的环境准备贴地填色。
  function addCoverage(airports) {
    for (const airport of airports) {
      const radius = airport.radius * 1000 / geography.metrePerUnit;
      const positions = Array.from({ length: 129 }, (_, i) => {
        const theta = i * Math.PI / 64;
        const [lon, lat] = geography.toDegrees(
          airport.point[0] + Math.cos(theta) * radius,
          airport.point[1] + Math.sin(theta) * radius,
        );
        return C.Cartesian3.fromDegrees(lon, lat, geography.height(lon, lat) * geography.verticalScale + 45);
      });
      const color = C.Color.fromCssColorString(airport.radius === 8 ? '#8ce0c7' : '#b3cce8');
      const material = C.Material.fromType('Color', { color });
      circles.set(airport.id, outlines.add({ positions, material }));
    }
    if (!C.GroundPrimitive.supportsMaterials(scene)) return;
    // The tint describes exercise coverage and is draped on the same terrain as the roads.
    const geometryInstances = airports.map(airport => new C.GeometryInstance({
      geometry: new C.CircleGeometry({
        center: C.Cartesian3.fromDegrees(...geography.toDegrees(...airport.point)),
        radius: airport.radius * 1000,
        vertexFormat: C.EllipsoidSurfaceAppearance.VERTEX_FORMAT,
      }),
    }));
    fill = scene.groundPrimitives.add(new C.GroundPrimitive({
      geometryInstances,
      appearance: new C.EllipsoidSurfaceAppearance({ material: fillMaterial }),
      classificationType: C.ClassificationType.TERRAIN,
      allowPicking: false,
    }));
  }

  // 按选中机场和图层透明度更新描边，无需每帧重新创建覆盖几何。
  return function setCoverage(airports, selected, alpha) {
    const key = selected + '/' + alpha;
    if (key === style) return;
    style = key;
    if (alpha && !circles.size) addCoverage(airports);
    outlines.show = alpha > 0;
    if (fill) {
      fill.show = outlines.show;
      fillMaterial.uniforms.color.alpha = alpha * .15;
    }
    for (const [id, line] of circles) {
      line.width = id === selected ? 2.4 : 1.5;
      line.material.uniforms.color.alpha = alpha * (id === selected ? .98 : .75);
    }
    scene.requestRender();
  };
}

// 将总览道路按等级批量建成贴地线，随后仅调整显示和透明度。
export function createCorridorRoadLayer(C, scene) {
  let layers;
  let lastOpacity = 0;

  return function setCorridorRoads(roads, opacity) {
    if (opacity === lastOpacity || !roads.length) return;
    lastOpacity = opacity;
    layers ??= [
      { width: 1.25, color: '#d3c6a3', alpha: .70 },
      { width: 2.1, color: '#f2c982', alpha: .91 },
    ].flatMap((style, rank) => {
      const geometryInstances = roads.filter(([tier]) => tier === rank).map(([, coordinates]) => new C.GeometryInstance({
        geometry: new C.GroundPolylineGeometry({
          positions: C.Cartesian3.fromDegreesArray(coordinates.flat()),
          width: style.width,
        }),
      }));
      if (!geometryInstances.length) return [];
      const material = C.Material.fromType('Color', { color: C.Color.fromCssColorString(style.color) });
      const primitive = scene.groundPrimitives.add(new C.GroundPolylinePrimitive({
        geometryInstances,
        appearance: new C.PolylineMaterialAppearance({ material }),
        classificationType: C.ClassificationType.TERRAIN,
        allowPicking: false,
      }));
      return [{ primitive, material, alpha: style.alpha }];
    });
    for (const { primitive, material, alpha } of layers) {
      primitive.show = opacity > 0;
      material.uniforms.color.alpha = opacity * alpha;
    }
    scene.requestRender();
  };
}
