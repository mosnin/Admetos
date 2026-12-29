FROM debian:trixie-slim
ENV HOME=/tmp LC_ALL=C.UTF-8 OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1 OPENCV_OPENCL_RUNTIME=disabled
WORKDIR /runner
# Unmodified OpenCV Zoo YOLOX-S model, Apache 2.0. No runtime downloads.
ADD --checksum=sha256:c5c2d13e59ae883e6af3b45daea64af4833a4951c92d116ec270d9ddbe998063 --chmod=0444 https://media.githubusercontent.com/media/opencv/opencv_zoo/48b10fa505aeb51fbd127fc60a5c660040e823b7/models/object_detection_yolox/object_detection_yolox_2022nov.onnx /runner/model.onnx
COPY --chmod=0444 MODEL_LICENSE vision.py /runner/
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install --no-install-recommends -y \
    python3 python3-opencv python3-numpy ffmpeg \
    && rm -rf /var/lib/apt/lists/*
USER 65534:65534
EXPOSE 8080
CMD ["python3", "-I", "/runner/vision.py", "--container"]
