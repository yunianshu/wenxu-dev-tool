/** 自测辅助：把一个「聚合入口」模块连同它直接引用的同目录实现模块，一起用「替身 require」隔离编译。
 *
 * 实现按职责拆成多个同目录模块后（如 deploy-service.js 只做聚合转发），只编译入口文件会让子模块
 * 经真实加载器拿到真依赖，替身失效。这里把入口直接引用的同目录模块识别为实现模块并递归隔离编译，
 * 其余依赖一律交给调用方的 resolve 决定用替身还是真模块，断言不变。
 *
 *   const service = compileWithStubs('../electron/deploy/deploy-service.js', (name) => {
 *     if (name === './ssh-service') return ssh
 *     return REAL
 *   })
 *
 * resolve(name) 返回该依赖的替身；返回 REAL 表示加载真实模块。
 * options.implementation：入口没有直接引用、但属于被测实现的同目录内部模块，点名后一并隔离编译。
 */
const fs = require('fs')
const path = require('path')
const Module = require('module')

const REAL = Symbol('real')

function compileWithStubs(entry, resolve, { implementation: internal = [] } = {}) {
  const entryFile = path.resolve(__dirname, '..', entry)
  const entryDir = path.dirname(entryFile)
  const source = fs.readFileSync(entryFile, 'utf8')
  // 入口直接引用的同目录模块 = 实现模块（聚合入口不直接依赖外部服务）
  const implementation = new Set([...internal, ...[...source.matchAll(/require\(\s*['"](\.[^'"]+)['"]\s*\)/g)].map((m) => m[1])])
  const cache = new Map()

  const compile = (file) => {
    if (cache.has(file)) return cache.get(file).exports
    const mod = new Module(file, module)
    mod.filename = file
    mod.paths = Module._nodeModulePaths(path.dirname(file))
    cache.set(file, mod) // 先登记再编译：模块之间循环引用时拿到的是对方当前的 exports
    mod.require = (name) => {
      const target = name.startsWith('./') ? path.resolve(path.dirname(file), name) : ''
      const sibling = implementation.has(name) && path.dirname(target) === entryDir
        ? [target, `${target}.js`, `${target}.cjs`].find((p) => fs.existsSync(p) && fs.statSync(p).isFile()) : ''
      if (sibling) return compile(sibling)
      const stub = resolve(name)
      return stub === REAL ? Module.prototype.require.call(mod, name) : stub
    }
    mod._compile(fs.readFileSync(file, 'utf8'), file)
    return mod.exports
  }

  return compile(entryFile)
}

module.exports = { compileWithStubs, REAL }
