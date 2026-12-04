// 独立的 WebGL 地形预览实现。通过程序生成网格、植被和叠加层呈现演练地形。
const reliefView = (() => {
  'use strict';

  const { heightAt, coverAt, noise, riverX } = terrainSource;
  const sun = [-.52, .77, -.36];
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

  // 用临近高程的有限差分估算法线，以便计算地形光照。
  function normalAt(x, y) {
    const step = 2.1;
    const dx = (heightAt(x + step, y) - heightAt(x - step, y)) / (step * 2);
    const dy = (heightAt(x, y + step) - heightAt(x, y - step)) / (step * 2);
    const length = Math.hypot(dx, 1, dy);
    return [-dx / length, 1 / length, -dy / length];
  }

  // 在主要演练区域内加密采样，外围网格适当稀疏。
  function axis(start, fineStart, fineEnd, end) {
    const values = [];
    for (let value = start; value < fineStart; value += 24) values.push(value);
    for (let value = fineStart; value <= fineEnd; value += 5) values.push(value);
    for (let value = fineEnd + 24; value <= end; value += 24) values.push(value);
    return values;
  }

  // 构造地形顶点、法线和地表颜色，再生成相邻网格三角形索引。
  function terrainGeometry() {
    const xs = axis(-2600, -410, 1600, 3500);
    const ys = axis(-3300, -320, 945, 2200);
    const positions = new Float32Array(xs.length * ys.length * 3);
    const normals = new Float32Array(positions.length);
    const colors = new Float32Array(positions.length);
    const indices = new Uint32Array((xs.length - 1) * (ys.length - 1) * 6);
    for (let j = 0; j < ys.length; j += 1) {
      for (let i = 0; i < xs.length; i += 1) {
        const x = xs[i];
        const y = ys[j];
        const offset = (j * xs.length + i) * 3;
        const h = heightAt(x, y);
        const normal = normalAt(x, y);
        const cover = coverAt(x, y);
        const canopy = clamp((cover - .32) * 2.9, 0, 1) * clamp((normal[1] - .47) * 1.7, 0, 1);
        const dust = noise(x * .024 + 42, y * .041) * .125;
        const isWater = Math.abs(x - riverX(y)) < 4 && y >= -460;
        const shadow = heightAt(x - 25, y - 17) > h + 35 ? .74 : 1;
        positions.set([x, h, y], offset);
        normals.set(normal, offset);
        colors.set(isWater ? [.19, .32, .33] : [
          (.69 - canopy * .37 + dust) * shadow,
          (.59 - canopy * .26 + dust) * shadow,
          (.43 - canopy * .24 + dust * .74) * shadow,
        ], offset);
      }
    }
    let at = 0;
    for (let y = 0; y < ys.length - 1; y += 1) {
      for (let x = 0; x < xs.length - 1; x += 1) {
        const a = y * xs.length + x;
        const b = a + xs.length;
        indices.set([a, b, a + 1, a + 1, b, b + 1], at);
        at += 6;
      }
    }
    return { positions, normals, colors, indices };
  }

  // 用固定种子生成植物位置。按覆盖率及河谷条件控制植被分布。
  function forestGeometry() {
    const positions = [];
    const colors = [];
    const normals = [];
    let rng = 702972;
    const random = () => {
      rng = (Math.imul(1664525, rng) + 1013904223) >>> 0;
      return rng / 4294967296;
    };
    for (let i = 0; i < 32500; i += 1) {
      const x = -525 + random() * 2310;
      const y = -515 + random() * 1600;
      const cover = coverAt(x, y);
      if (cover < .42 + random() * .19 || Math.abs(x - riverX(y)) < 9 || normalAt(x, y)[1] < .57) continue;
      const base = heightAt(x, y) - .4;
      const size = 3.5 + random() ** 1.36 * 12;
      const radius = size * (.22 + .11 * random());
      const tint = random();
      const spin = random() * Math.PI;
      const foliage = [.155 + tint * .118, .215 + tint * .103, .111 + tint * .067];
      const appendCone = (low, high, r, shade) => {
        for (let face = 0; face < 5; face += 1) {
          const a = spin + face * Math.PI * 2 / 5;
          const b = a + Math.PI * 2 / 5;
          const direction = (a + b) / 2;
          const nx = Math.cos(direction) * .89;
          const nz = Math.sin(direction) * .89;
          positions.push(x + Math.cos(a) * r, base + low, y + Math.sin(a) * r,
            x + Math.cos(b) * r, base + low, y + Math.sin(b) * r, x, base + high, y);
          for (let i = 0; i < 3; i += 1) {
            normals.push(nx, .46, nz);
            colors.push(...foliage.map(value => value * shade));
          }
        }
      };
      appendCone(size * .10, size * .83, radius, .82);
      appendCone(size * .41, size, radius * .74, 1.07);
    }
    return { positions: new Float32Array(positions), normals: new Float32Array(normals), colors: new Float32Array(colors) };
  }

  // 顶点着色器将地表与植被顶点送入相机投影，并传递片元计算需要的数据。
  const vertexSource = `#version 300 es
    precision highp float;
    in vec3 position;
    in vec3 normal;
    in vec3 color;
    uniform mat4 viewProjection;
    out vec3 worldPoint;
    out vec3 terrainNormal;
    out vec3 tone;
    void main(){
      worldPoint=position; terrainNormal=normal; tone=color;
      gl_Position=viewProjection*vec4(position,1.);
    }`;

  // 片元着色器根据地形和视角计算颜色、光照及叠加纹理。
  const fragmentSource = `#version 300 es
    precision highp float;
    in vec3 worldPoint;
    in vec3 terrainNormal;
    in vec3 tone;
    uniform vec3 eye;
    uniform vec3 sun;
    uniform sampler2D overlay;
    uniform bool trees;
    uniform bool overhead;
    out vec4 rgba;
    float grain(vec2 p){return fract(sin(dot(p,vec2(47.125,71.938)))*22369.178);}
    void main(){
      vec3 n=normalize(terrainNormal);
      float light=max(0.,dot(n,sun));
      float contrast=overhead ? .64+light*.46 : .42+light*.77;
      float dust=(grain(floor(worldPoint.xz*1.3))-.5)*.052;
      float striation=sin(worldPoint.y*.22+sin(worldPoint.x*.058+worldPoint.z*.09)*2.)*.014;
      vec3 ground=tone*contrast+(trees?vec3(0.):vec3(dust+striation));
      if(overhead){
        float contour=abs(fract(worldPoint.y/18.+.5)-.5);
        ground=mix(vec3(.91,.92,.855),ground,.32);
        ground*=1.-(1.-smoothstep(0.,.047,contour))*.13;
      }
      vec2 uv=worldPoint.xz/vec2(1200.,680.);
      if(all(greaterThanEqual(uv,vec2(0.))) && all(lessThanEqual(uv,vec2(1.)))){
        vec4 layer=texture(overlay,uv);
        vec3 paint=layer.rgb*mix(.63,1.,light);
        if(trees) paint*=.72;
        ground=mix(ground,paint,layer.a);
      }
      float atmosphere=overhead ? 0. : smoothstep(850.,3900.,length(eye-worldPoint))*.93;
      rgba=vec4(mix(ground,vec3(.686,.745,.767),atmosphere),1.);
    }`;

  const subtract = (a, b) => a.map((value, i) => value - b[i]);
  const normalize = v => v.map(value => value / Math.hypot(...v));
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const dot = (a, b) => a.reduce((sum, value, i) => sum + value * b[i], 0);

  // 用观察位置与目标点构造相机视图矩阵。
  function viewMatrix(eye, at) {
    const z = normalize(subtract(eye, at));
    const x = normalize(cross([0, 1, 0], z));
    const y = cross(z, x);
    return [x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0,
      -dot(x, eye), -dot(y, eye), -dot(z, eye), 1];
  }

  // 按俯视或透视模式计算投影及裁剪面。
  function perspective(aspect, zoom, overhead) {
    const near = 3;
    const far = 8500;
    if (overhead) {
      const h = 620 / zoom;
      const w = h * aspect;
      return [2 / w, 0, 0, 0, 0, 2 / h, 0, 0, 0, 0, -2 / (far - near), 0, 0, 0, -(far + near) / (far - near), 1];
    }
    const f = 1 / Math.tan(.74 / 2);
    return [f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) / (near - far), -1,
      0, 0, 2 * far * near / (near - far), 0];
  }

  // 按 WebGL 使用的列主序组合两个 4×4 矩阵。
  function multiply(a, b) {
    const result = new Float32Array(16);
    for (let col = 0; col < 4; col += 1) {
      for (let row = 0; row < 4; row += 1) {
        result[col * 4 + row] = a[row] * b[col * 4] + a[4 + row] * b[col * 4 + 1] +
          a[8 + row] * b[col * 4 + 2] + a[12 + row] * b[col * 4 + 3];
      }
    }
    return result;
  }

  // 在支持 WebGL 2 的画布上初始化着色器、网格与纹理。
  function create(canvas) {
    const gl = canvas.getContext('webgl2', { antialias: true, alpha: false });
    if (!gl) return null;
    const compile = (type, source) => {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
      return shader;
    };
    const program = gl.createProgram();
    gl.attachShader(program, compile(gl.VERTEX_SHADER, vertexSource));
    gl.attachShader(program, compile(gl.FRAGMENT_SHADER, fragmentSource));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
    gl.useProgram(program);
    const uniforms = Object.fromEntries(['viewProjection', 'eye', 'sun', 'overlay', 'trees', 'overhead'].map(name => [name, gl.getUniformLocation(program, name)]));

    // 为网格建立顶点数组和缓冲区，以便后续直接绘制。
    function bind(geometry) {
      const vertexArray = gl.createVertexArray();
      gl.bindVertexArray(vertexArray);
      for (const [name, data] of Object.entries({ position: geometry.positions, normal: geometry.normals, color: geometry.colors })) {
        const buffer = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
        const attribute = gl.getAttribLocation(program, name);
        gl.enableVertexAttribArray(attribute);
        gl.vertexAttribPointer(attribute, 3, gl.FLOAT, false, 0, 0);
      }
      if (geometry.indices) {
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, geometry.indices, gl.STATIC_DRAW);
      }
      return { vertexArray, count: geometry.indices?.length ?? geometry.positions.length / 3 };
    }
    const terrain = bind(terrainGeometry());
    const trees = bind(forestGeometry());
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.enable(gl.DEPTH_TEST);
    gl.clearColor(.690, .748, .774, 1);
    gl.uniform3fv(uniforms.sun, sun);

    const view = { x: 601, y: 300, zoom: 1, angle: .32, pitch: .55, overhead: false };
    let matrix;
    let ratio;

    // 结合当前视角与设备像素比绘制地形和植被。
    function render() {
      const device = Math.min(window.devicePixelRatio || 1, 1.7);
      const width = Math.max(1, Math.round(canvas.clientWidth * device));
      const height = Math.max(1, Math.round(canvas.clientHeight * device));
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      ratio = width / height;
      const targetHeight = heightAt(view.x, view.y) * .63 + 60;
      const at = [view.x, targetHeight, view.y];
      const distance = 885 / view.zoom;
      const pitch = view.overhead ? Math.PI / 2 - .000015 : view.pitch;
      const angle = view.overhead ? 0 : view.angle;
      const eye = [at[0] + Math.sin(angle) * Math.cos(pitch) * distance,
        at[1] + Math.sin(pitch) * distance, at[2] + Math.cos(angle) * Math.cos(pitch) * distance];
      eye[1] = Math.max(eye[1], heightAt(eye[0], eye[2]) + 8);
      matrix = multiply(perspective(ratio, view.zoom, view.overhead), viewMatrix(eye, at));
      gl.viewport(0, 0, width, height);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.uniformMatrix4fv(uniforms.viewProjection, false, matrix);
      gl.uniform3fv(uniforms.eye, eye);
      gl.uniform1i(uniforms.overhead, view.overhead);
      gl.uniform1i(uniforms.trees, false);
      gl.bindVertexArray(terrain.vertexArray);
      gl.drawElements(gl.TRIANGLES, terrain.count, gl.UNSIGNED_INT, 0);
      if (!view.overhead) {
        gl.uniform1i(uniforms.trees, true);
        gl.bindVertexArray(trees.vertexArray);
        gl.drawArrays(gl.TRIANGLES, 0, trees.count);
      }
    }

    // 使用当前视图投影矩阵将地表点换算为屏幕坐标。
    function projectPoint(x, y, offset = 0) {
      if (!matrix) return null;
      const h = heightAt(x, y) + offset;
      const vx = matrix[0] * x + matrix[4] * h + matrix[8] * y + matrix[12];
      const vy = matrix[1] * x + matrix[5] * h + matrix[9] * y + matrix[13];
      const w = matrix[3] * x + matrix[7] * h + matrix[11] * y + matrix[15];
      if (w <= 0) return null;
      return [canvas.clientWidth * (1 + vx / w) / 2, canvas.clientHeight * (1 - vy / w) / 2];
    }

    // 将画布图层上传到现有纹理，为火场动态叠加复用地形网格。
    function setOverlay(source) {
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
      gl.generateMipmap(gl.TEXTURE_2D);
    }

    return { view, render, projectPoint, setOverlay };
  }

  return { create, heightAt };
})();
