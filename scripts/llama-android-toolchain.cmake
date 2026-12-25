# NDK r27 selects linux-x86_64 clang wrappers that cannot execute on an aarch64
# Android/Termux host. This wrapper includes the real NDK toolchain, then points
# the compiler at Termux clang while keeping the NDK sysroot, headers and STL.
if(NOT DEFINED ANDROID_NDK OR ANDROID_NDK STREQUAL "")
    message(FATAL_ERROR "ANDROID_NDK must point at the installed Android NDK")
endif()

set(ANDROID_HOST_TAG linux-x86_64 CACHE STRING "NDK host toolchain tag")
set(CMAKE_TRY_COMPILE_PLATFORM_VARIABLES ANDROID_NDK TERMUX_PREFIX ANDROID_HOST_TAG ANDROID_ABI ANDROID_PLATFORM ANDROID_STL)
include("${ANDROID_NDK}/build/cmake/android.toolchain.cmake")

if(NOT DEFINED TERMUX_PREFIX OR TERMUX_PREFIX STREQUAL "")
    set(TERMUX_PREFIX "/data/data/com.termux/files/usr")
endif()

set(CMAKE_C_COMPILER "${TERMUX_PREFIX}/bin/clang")
set(CMAKE_CXX_COMPILER "${TERMUX_PREFIX}/bin/clang++")
set(CMAKE_C_COMPILER_TARGET "aarch64-linux-android26")
set(CMAKE_CXX_COMPILER_TARGET "aarch64-linux-android26")

set(NDK_PREBUILT "${ANDROID_NDK}/toolchains/llvm/prebuilt/${ANDROID_HOST_TAG}")
set(NDK_CLANG_LIB "${NDK_PREBUILT}/lib/clang/18/lib/linux/aarch64")
set(NDK_ANDROID_LIB "${NDK_PREBUILT}/sysroot/usr/lib/aarch64-linux-android")
string(REGEX REPLACE "^android-" "" ANDROID_API_LEVEL "${ANDROID_PLATFORM}")
set(CMAKE_C_STANDARD_LIBRARIES "-L${NDK_CLANG_LIB} -L${NDK_ANDROID_LIB}/${ANDROID_API_LEVEL} -L${NDK_ANDROID_LIB} -lc -latomic -lm" CACHE STRING "NDK C link libraries" FORCE)
set(CMAKE_CXX_STANDARD_LIBRARIES "-L${NDK_CLANG_LIB} -L${NDK_ANDROID_LIB}/${ANDROID_API_LEVEL} -L${NDK_ANDROID_LIB} -lc++_shared -lc -latomic -l:libunwind.a -lm" CACHE STRING "NDK C++ link libraries" FORCE)
