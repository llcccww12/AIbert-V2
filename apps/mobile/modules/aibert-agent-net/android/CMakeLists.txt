cmake_minimum_required(VERSION 3.22.1)
project(aibert_agent_net_bridge LANGUAGES CXX)
if(NOT DEFINED CINDY_AGENT_NET_NATIVE_DIR)
  message(FATAL_ERROR "CINDY_AGENT_NET_NATIVE_DIR is required")
endif()
add_library(aibert_agent_net_native SHARED IMPORTED)
set_target_properties(aibert_agent_net_native PROPERTIES
  IMPORTED_LOCATION "${CINDY_AGENT_NET_NATIVE_DIR}/dist/android/${ANDROID_ABI}/libaibert_agent_net_native.so"
  # Rust's cdylib has no SONAME by default. Link by library name rather than
  # embedding the build machine's absolute path in the APK's DT_NEEDED.
  IMPORTED_NO_SONAME TRUE)
add_library(aibert_agent_net_bridge SHARED src/main/cpp/bridge.cpp)
target_include_directories(aibert_agent_net_bridge PRIVATE "${CINDY_AGENT_NET_NATIVE_DIR}/include")
target_link_libraries(aibert_agent_net_bridge aibert_agent_net_native)
# NDK r27 defaults to 4 KiB ELF load alignment. Google Play requires 16 KiB.
target_link_options(aibert_agent_net_bridge PRIVATE
  "-Wl,-z,max-page-size=16384"
  "-Wl,-z,common-page-size=16384")
