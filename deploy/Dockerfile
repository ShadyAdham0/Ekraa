# The Ekraa tajweed teacher (madd and ghunnah after a session) as an online service (int8 ONNX, no PyTorch). Build from the project folder:
#   docker build -f deploy/Dockerfile -t ekraa-judge .
FROM python:3.11-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 EKRAA_PUBLIC=1 EKRAA_TRUST_PROXY=1 PORT=8080
RUN pip install --no-cache-dir onnxruntime==1.23.2 numpy==2.3.5 quran-transcript==0.6.4 diff-match-patch==20241021 \
 && useradd --create-home judge
WORKDIR /app
COPY helper/server.py helper/judge.py helper/lite.py ./
# the 611 MB model: from the build folder if it is there (tools/export_judge.py), otherwise downloaded from MODEL_URL
COPY models/judge/ ./models/judge/
ARG MODEL_URL=""
ENV MODEL_URL=${MODEL_URL}
RUN [ -f models/judge/judge.int8.onnx ] || python -c "import os,urllib.request; urllib.request.urlretrieve(os.environ['MODEL_URL'], 'models/judge/judge.int8.onnx')"
ENV EKRAA_JUDGE_DIR=/app/models/judge
USER judge
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s CMD python -c "import urllib.request,os; urllib.request.urlopen('http://127.0.0.1:%s/status' % os.environ['PORT'])"
CMD ["python", "server.py"]
