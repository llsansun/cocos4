# 3D Gaussian Splatting Demo

基于 Cocos4 引擎 `feature/3d-gaussian-splatting` 分支的实时 3D Gaussian Splatting 演示。
页面用纯浏览器 API（WebGL2）直接驱动引擎的 `GaussianSplatRenderer` / `GaussianSplatStage`，
不依赖 Cocos Creator 工程结构与内置 effect 资源。

## 运行

在仓库根目录执行：

```sh
node demos/gaussian-splatting/build-engine.cjs   # 构建 demo 专用引擎（ESM，含 3DGS 模块）
python3 -m http.server 48950 --bind 127.0.0.1 --directory demos/gaussian-splatting
```

然后用浏览器打开 <http://127.0.0.1:48950/index.html>。

- 构建产物位于 `demos/gaussian-splatting/dist/engine/`（已 gitignore，需本地构建）。
- 该目录在 `llsansun/cocos4` 的 `feature/3d-gaussian-splatting` 分支上运行；若检出该分支前已构建过引擎，重新执行 `build-engine.cjs` 即可。

## 操作

- 左键拖动：环绕相机
- 滚轮：缩放相机距离
- 「低通滤波 filterScale」：`0.3` 附近为论文默认抗锯齿强度，越大越模糊
- 「最大半径 maxSigma」：屏幕空间 splat 半径上限（像素）
- 「不透明度倍率 opacityScale」：整体透明度缩放
- 「每帧深度排序」：关闭后使用相机静止时缓存的排序顺序
- 「自动旋转」「重置视角」：演示相机控制

## 数据

`assets/demo.ply` 由 `cocos/rendering/gaussian-splatting/ply-utils.ts` 解析，采用标准 3DGS 二进制 PLY 格式
（`x/y/z`、`f_dc_0..2`、`opacity`、`scale_0..2`、`rot_0..3`，小端）。可用任何 3DGS 训练产物替换该文件：

```sh
# 例如用 3DGS 官方输出的 point_cloud.ply 覆盖：
cp /path/to/your/point_cloud.ply demos/gaussian-splatting/assets/demo.ply
```

## 实现说明

- 每个 splat 每帧实例化绘制一个四边形（`drawElementsInstanced`），4 顶点 / 2 三角形
- 属性打包为 RGBA32F 纹理：位置+opacity、协方差（每 splat 2 个纹素）、线性颜色、排序置换
- 顶点着色器用 EWA splatting 把 3D 协方差通过 Jacobian 投影到屏幕空间，做 2D 对称矩阵特征分解得到椭圆的主轴和半径
- 片段着色器计算高斯衰减并输出预乘 alpha（混合 `ONE, ONE_MINUS_SRC_ALPHA`）
- CPU 每帧按相机距离从远到近排序（`GaussianSplatSorter`），排序结果写入 order 纹理
- 渲染阶段 `GaussianSplatStage` 以 priority 19 挂在默认 `ForwardFlow` 中，通过颜色专用 render pass（`LOAD`）叠加到场景颜色上
