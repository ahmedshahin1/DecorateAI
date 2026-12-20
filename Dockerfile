# Decorate AI — website container (Hugging Face Space, or any Docker host). $0: no paid services.
# Includes the free local AI image engine (CPU) so renders never depend on a third party.

# ---------- build the app bundle ----------
FROM node:22-bookworm-slim AS build
WORKDIR /src
RUN corepack enable
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile --config.node-linker=hoisted
COPY . .
RUN pnpm build && node scripts/build-runtime.mjs && node scripts/stage-app.mjs

# ---------- runtime ----------
FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-venv ca-certificates \
    && rm -rf /var/lib/apt/lists/*
# Optional local AI engine (PyTorch CPU + diffusers + models, ~5 GB) for the advanced 3-D / local modes only.
# The default AI photo needs none of it: build with --build-arg WITH_LOCAL_AI=1 to include it.
ARG WITH_LOCAL_AI=0
COPY local-ai/requirements.txt local-ai/download_models.py /opt/local-ai/
RUN if [ "$WITH_LOCAL_AI" = "1" ]; then \
      python3 -m venv /opt/ai \
      && /opt/ai/bin/pip install --no-cache-dir --index-url https://download.pytorch.org/whl/cpu torch==2.5.1 \
      && /opt/ai/bin/pip install --no-cache-dir -r /opt/local-ai/requirements.txt \
      && LOCAL_AI_MODELS_DIR=/opt/models HF_HUB_DISABLE_XET=1 /opt/ai/bin/python /opt/local-ai/download_models.py \
      && /opt/ai/bin/python -c "import urllib.request; urllib.request.urlretrieve('https://huggingface.co/onnx-community/BiRefNet_lite-ONNX/resolve/main/onnx/model.onnx', '/opt/models/birefnet_lite.onnx')"; \
    fi
WORKDIR /app
COPY --from=build /src/desktop/stage /app
# Hugging Face runs containers as uid 1000 (the "node" user in this image).
# /opt/models/transformers: placement models (detector, segmenter, depth) download there on first start.
RUN mkdir -p /data /opt/models/transformers && chown -R node:node /data /app /opt/models/transformers
USER node
ENV NODE_ENV=production \
    PORT=7860 \
    DATA_DIR=/data \
    APP_DIR=/app \
    LOCAL_AI_PYTHON=/opt/ai/bin/python \
    LOCAL_AI_MODELS_DIR=/opt/models \
    IMAGE_PROVIDER=auto \
    ONLINE_AI=on \
    LLM_MODE=auto \
    LOCAL_AI_QUALITY=balanced
EXPOSE 7860
CMD ["node", "runtime/server-entry.cjs"]
