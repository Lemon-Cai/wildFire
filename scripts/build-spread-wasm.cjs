// 用 WASI SDK 生成浏览器二进制，并从同一份字节生成 file:// 预览入口。
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

if (!process.env.WASI_SDK_PATH) {
  console.error('请将 WASI_SDK_PATH 指向已解压的 WASI SDK 目录。');
  process.exit(1);
}

const directory = path.resolve(__dirname, '..', 'wasm');
const compiler = path.resolve(process.env.WASI_SDK_PATH, 'bin', process.platform === 'win32' ? 'clang++.exe' : 'clang++');
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'fireline-wasm-'));
try {
  const output = path.join(temporary, 'spread.wasm');
  const args = [
    '--target=wasm32-wasip1', '-mcpu=generic', '-std=c++20', '-Wall', '-Wextra', '-Werror',
    '-O3', '-flto', '-DNDEBUG', '-fno-exceptions', '-mexec-model=reactor',
    '-Wl,--export=build_landscape,--export=solve_spread,--export=__heap_base,--export-memory,--strip-all',
    path.join(directory, 'spread.cpp'), '-o', output,
  ];
  const build = spawnSync(compiler, args, { stdio: 'inherit' });
  if (build.error || build.status !== 0) throw build.error ?? new Error('Wasm 编译失败');

  const bytes = fs.readFileSync(output);
  const module = new WebAssembly.Module(bytes);
  const supported = ['env.custom_rate', 'wasi_snapshot_preview1.random_get'];
  const unknown = WebAssembly.Module.imports(module).filter(({ module, name, kind }) =>
    kind !== 'function' || !supported.includes(`${module}.${name}`));
  if (unknown.length) throw new Error(`浏览器入口缺少 Wasm 导入函数 ${JSON.stringify(unknown)}`);
  fs.writeFileSync(path.join(directory, 'spread.wasm'), bytes);
  fs.writeFileSync(path.join(directory, 'spread-file.js'),
    '// 由 scripts/build-spread-wasm.cjs 生成。供 file:// 预览加载同一份 Wasm 字节。\n' +
    `globalThis.firelineSpreadWasmBase64 = '${bytes.toString('base64')}';\n`);
  console.log(`已生成 wasm/spread.wasm（${bytes.length} 字节）和 wasm/spread-file.js`);
} finally {
  fs.rmSync(temporary, { recursive: true, force: true });
}
