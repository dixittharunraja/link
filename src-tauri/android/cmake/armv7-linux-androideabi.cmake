# CMake toolchain for C libraries the core builds from source (libopus, through audiopus_sys) for
# armv7-linux-androideabi. The NDK's toolchain reads the ABI and API level as CMake variables, which a build script
# cannot pass, so this file sets them and hands over to it. scripts/build.mjs points
# CMAKE_TOOLCHAIN_FILE_<target> here.
set(ANDROID_ABI armeabi-v7a)
set(ANDROID_PLATFORM android-29)
include("$ENV{ANDROID_NDK_HOME}/build/cmake/android.toolchain.cmake")
