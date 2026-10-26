# 小橘四脚行走

`input-side.png` 是小橘原画的侧身姿态参考。`xiaoju-h3-quadruped-right.mp4` 是本机 MiniMax H3 图生视频生成的 124 帧原片，使用 `generate_h3_quadruped.py`、`H3_workflow.json` 和种子 `20261026`。原片保持右向侧身，前后四爪交替踏步。

`convert_h3_walk.py` 每隔一帧从原片取样，移除固定浅色背景，生成 62 帧的透明 `running-right.webp`；左向动画由这些视频帧镜像得到。对应的 `*-still.webp` 用于减少动态效果偏好。把四个 WebP 放进小橘的宠物包后，可用 `plugins/pets/tools/build-pet-pack.py` 重建 `.palpet`。

生成视频需要本机安装的 MiniMax H3 ComfyUI 工作流；转换需要 Pillow、imageio、NumPy 和 SciPy。
