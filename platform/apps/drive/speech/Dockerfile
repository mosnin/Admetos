# Keep speech out of the general renderer. Dependencies are pinned and
# verified at build time. Runtime gets no network, service tokens or mounts.
FROM debian:trixie-slim AS build
RUN apt-get update && apt-get install --no-install-recommends -y cmake g++ make
ADD --checksum=sha256:870ba21409cdf66697dc4db15ebdb13bc67037d76c7cc63756c81471d8f1731a https://codeload.github.com/ggml-org/whisper.cpp/tar.gz/refs/tags/v1.8.3 /src/whisper.tar.gz
WORKDIR /src
RUN tar -xzf whisper.tar.gz --strip-components=1 && cmake -B build \
  -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DGGML_NATIVE=OFF \
  -DGGML_OPENMP=OFF -DWHISPER_BUILD_TESTS=OFF -DWHISPER_BUILD_SERVER=OFF \
  && cmake --build build -j2 --target whisper-cli && strip build/bin/whisper-cli

FROM debian:trixie-slim
RUN apt-get update && apt-get install --no-install-recommends -y python3 ffmpeg \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /runner
ADD --checksum=sha256:422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898 --chmod=0444 https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-base-q5_1.bin /runner/model.bin
COPY --from=build /src/build/bin/whisper-cli /usr/local/bin/whisper-cli
COPY --from=build /src/LICENSE /runner/WHISPER_CPP_LICENSE
COPY --chmod=0444 WHISPER_LICENSE speech.py /runner/
USER 65534:65534
ENV LC_ALL=C.UTF-8 PYTHONDONTWRITEBYTECODE=1
EXPOSE 8080
CMD ["python3", "-I", "/runner/speech.py"]
