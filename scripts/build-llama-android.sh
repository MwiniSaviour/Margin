#!/data/data/com.termux/files/usr/bin/env bash
# Build our own llama.cpp shared libraries for arm64-v8a and stage them as APK jniLibs.
# Pinned upstream: ggml-org/llama.cpp tag v1.1.1, commit
# 1579b02545274244eb159d204218d8dfab37baf0 (fetched by SHA, never by branch).
# No third-party llama.cpp AAR or runtime is downloaded by this script.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TERMUX_PREFIX="${PREFIX:-/data/data/com.termux/files/usr}"
CACHE_DIR="${STUDYGUIDE_LLAMA_CACHE:-$HOME/.cache/studyguide-llama}"
SOURCE_DIR="$CACHE_DIR/src"
BUILD_DIR="$CACHE_DIR/build-android-arm64"
JNI_DIR="$ROOT/android/app/src/main/jniLibs/arm64-v8a"
NDK="${ANDROID_NDK_HOME:-${NDK_HOME:-$HOME/android-sdk/ndk/27.2.12479018}}"
PINNED_COMMIT="1579b02545274244eb159d204218d8dfab37baf0"
PINNED_TAG="v1.1.1"
HOST_TAG="linux-x86_64"
JOBS="${JOBS:-2}"

if [ ! -d "$NDK/build/cmake" ]; then
    echo "Android NDK not found at $NDK; set ANDROID_NDK_HOME." >&2
    exit 1
fi

mkdir -p "$CACHE_DIR"
if [ ! -d "$SOURCE_DIR/.git" ]; then
    git init -q "$SOURCE_DIR"
    git -C "$SOURCE_DIR" remote add origin https://github.com/ggml-org/llama.cpp.git
fi
git -C "$SOURCE_DIR" config http.version HTTP/1.1

current="$(git -C "$SOURCE_DIR" rev-parse HEAD 2>/dev/null || true)"
if [ "$current" != "$PINNED_COMMIT" ]; then
    echo "Fetching llama.cpp $PINNED_TAG ($PINNED_COMMIT)"
    git -C "$SOURCE_DIR" fetch --depth 1 origin "$PINNED_COMMIT"
    git -C "$SOURCE_DIR" checkout -q --detach FETCH_HEAD
fi
fetched="$(git -C "$SOURCE_DIR" rev-parse HEAD)"
if [ "$fetched" != "$PINNED_COMMIT" ]; then
    echo "Pinned commit mismatch: $fetched" >&2
    exit 1
fi

# Termux has no /usr/bin/env; Makefiles and helper scripts cloned from upstream need the absolute path.
find "$SOURCE_DIR" -path '*/.git' -prune -o -type f -print0 \
    | xargs -0 sed -i '1s|^#!/usr/bin/env |#!/data/data/com.termux/files/usr/bin/env |'

rm -rf "$BUILD_DIR"
mkdir -p "$BUILD_DIR" "$JNI_DIR"

echo "Configuring CMake with NDK $(sed -n 's/^Pkg.Revision = //p' "$NDK/source.properties")"
cmake -S "$ROOT/android/app/src/main/cpp" -B "$BUILD_DIR" \
    -DCMAKE_TOOLCHAIN_FILE="$ROOT/scripts/llama-android-toolchain.cmake" \
    -DANDROID_NDK="$NDK" \
    -DTERMUX_PREFIX="$TERMUX_PREFIX" \
    -DANDROID_ABI=arm64-v8a \
    -DANDROID_PLATFORM=android-26 \
    -DANDROID_STL=c++_shared \
    -DCMAKE_BUILD_TYPE=Release \
    -DLLAMA_CPP_SOURCE="$SOURCE_DIR" \
    -DBUILD_SHARED_LIBS=ON \
    -DGGML_NATIVE=OFF \
    -DGGML_BACKEND_DL=OFF \
    -DGGML_CPU_ALL_VARIANTS=OFF \
    -DGGML_OPENMP=OFF \
    -DGGML_CPU_ARM_ARCH=armv8.2-a+dotprod+fp16 \
    -DLLAMA_BUILD_COMMON=OFF \
    -DLLAMA_BUILD_TESTS=OFF \
    -DLLAMA_BUILD_EXAMPLES=OFF \
    -DLLAMA_BUILD_SERVER=OFF \
    -DLLAMA_CURL=OFF

cmake --build "$BUILD_DIR" --target studyguide_llama_jni --parallel "$JOBS"

# The CPU backend is linked into libggml.so (GGML_BACKEND_DL=OFF), so it is a
# normal DT_NEEDED library and registers itself. Dynamic backend discovery cannot
# work on Android because extractNativeLibs=false keeps the .so files inside the APK.
rm -f "$JNI_DIR"/libggml-cpu-*.so "$JNI_DIR"/libggml-cpu.so
cp -f "$BUILD_DIR"/libstudyguide_llama_jni.so "$JNI_DIR"/
cp -f "$BUILD_DIR"/bin/libllama.so. "$JNI_DIR"/libllama.so
cp -f "$BUILD_DIR"/bin/libggml.so. "$JNI_DIR"/libggml.so
cp -f "$BUILD_DIR"/bin/libggml-base.so. "$JNI_DIR"/libggml-base.so
cp -f "$BUILD_DIR"/bin/libggml-cpu.so. "$JNI_DIR"/libggml-cpu.so
cp -f "$NDK/toolchains/llvm/prebuilt/$HOST_TAG/sysroot/usr/lib/aarch64-linux-android/libc++_shared.so" "$JNI_DIR"/

# CMake emits SONAME/DT_NEEDED with a trailing dot when VERSION is empty. Android
# extracts only lib*.so, so normalize those bytes to a plain NUL-terminated name.
python3 - "$JNI_DIR" <<'PY'
from pathlib import Path
import sys
jni = Path(sys.argv[1])
for library in jni.glob('*.so*'):
    data = library.read_bytes()
    for name in ('libllama.so', 'libggml.so', 'libggml-base.so', 'libggml-cpu.so'):
        data = data.replace((name + '.').encode() + b'\0', name.encode() + b'\0\0')
    library.write_bytes(data)
PY

if command -v llvm-strip >/dev/null 2>&1; then
    for library in "$JNI_DIR"/*.so*; do llvm-strip --strip-unneeded "$library" || true; done
fi

echo "Staged libraries in $JNI_DIR:"
ls -lh "$JNI_DIR"
