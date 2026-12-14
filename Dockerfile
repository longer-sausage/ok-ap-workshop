FROM python:3.12-slim
WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 HOME=/tmp
# Only the QtCore imports of the desktop stores are needed on Linux. Match the
# locked Shiboken ABI using the Linux Qt wheel instead of the Windows-only bundle.
RUN apt-get update && apt-get install -y --no-install-recommends libglib2.0-0 && rm -rf /var/lib/apt/lists/*
COPY --from=desktop /uv.lock /tmp/desktop.lock
RUN python - <<'PY'
import subprocess, sys, tomllib
with open("/tmp/desktop.lock", "rb") as stream:
    versions = {p["name"]: p["version"] for p in tomllib.load(stream)["package"]}
subprocess.run([sys.executable, "-m", "pip", "install", "--no-cache-dir", "--only-binary=:all:",
                "Pillow==" + versions["pillow"], "PySide6-Essentials==" + versions["shiboken6"]], check=True)
PY

# Copy only trusted validation modules. Namespace packages avoid the desktop GUI
# imports in the application's package initializers.
COPY --from=desktop /src/core/local_meta.py /src/core/user_data.py src/core/
COPY --from=desktop /src/data/game_map.py /src/data/map_images.py src/data/
COPY --from=desktop /src/route/store.py /src/route/default_meta.py src/route/
COPY --from=desktop /src/patrol/store.py /src/patrol/progress.py /src/patrol/default_meta.py src/patrol/
COPY --from=desktop /src/workshop/package.py /src/workshop/preview.py /src/workshop/store.py src/workshop/
COPY --from=desktop /assets/map/ assets/map/
COPY reviewer/*.py reviewer/
COPY tests/test_reviewer.py tests/
USER 65532:65532
RUN python tests/test_reviewer.py
ENTRYPOINT ["python", "reviewer/review.py"]
