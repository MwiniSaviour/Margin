cmake_minimum_required(VERSION 3.22)
project(studyguide_llama_jni LANGUAGES C CXX)

# scripts/build-llama-android.sh pins and checks out the llama.cpp source tree.
set(LLAMA_CPP_SOURCE "" CACHE PATH "Pinned llama.cpp source tree")
if(NOT LLAMA_CPP_SOURCE OR NOT EXISTS "${LLAMA_CPP_SOURCE}/CMakeLists.txt")
    message(FATAL_ERROR "LLAMA_CPP_SOURCE must point to the pinned llama.cpp checkout")
endif()

set(BUILD_SHARED_LIBS ON CACHE BOOL "Build shared libraries" FORCE)
set(GGML_NATIVE OFF CACHE BOOL "" FORCE)
# Android packages native libs inside the APK (extractNativeLibs=false), so the
# dynamic backend loader cannot discover libggml-cpu-*.so. Link the CPU backend
# statically instead (libggml.so -> libggml-cpu.so DT_NEEDED).
set(GGML_BACKEND_DL OFF CACHE BOOL "" FORCE)
set(GGML_CPU_ALL_VARIANTS OFF CACHE BOOL "" FORCE)
set(GGML_OPENMP OFF CACHE BOOL "" FORCE)
set(GGML_CPU_ARM_ARCH "armv8.2-a+dotprod+fp16" CACHE STRING "" FORCE)
set(LLAMA_BUILD_COMMON OFF CACHE BOOL "" FORCE)
set(LLAMA_BUILD_TESTS OFF CACHE BOOL "" FORCE)
set(LLAMA_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)
set(LLAMA_BUILD_SERVER OFF CACHE BOOL "" FORCE)
set(LLAMA_CURL OFF CACHE BOOL "" FORCE)

add_subdirectory("${LLAMA_CPP_SOURCE}" "${CMAKE_BINARY_DIR}/llama.cpp")

# Android extracts only lib*.so from an APK; versioned sonames such as libllama.so.1 are not installed.
foreach(target llama ggml ggml-base ggml-cpu)
    if(TARGET ${target})
        set_target_properties(${target} PROPERTIES VERSION "" SOVERSION "")
    endif()
endforeach()

add_library(studyguide_llama_jni SHARED llama_jni.cpp)
target_compile_features(studyguide_llama_jni PRIVATE cxx_std_17)
target_compile_options(studyguide_llama_jni PRIVATE -Wno-deprecated-declarations)
target_include_directories(studyguide_llama_jni PRIVATE
    "${LLAMA_CPP_SOURCE}/include"
    "${LLAMA_CPP_SOURCE}/ggml/include")
target_link_libraries(studyguide_llama_jni PRIVATE llama ggml)
