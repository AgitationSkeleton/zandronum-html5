# [zhtml5] Native host tools for the web build: lemon, re2c and zipdir.
# They run on the build machine (generated parsers, the scanner and the engine's
# pk3s), so they are built with the native compiler (MSVC from C:\BuildTools),
# never with Emscripten. tools/build_engine.ps1 builds this first.

cmake_minimum_required(VERSION 3.13)
project(ZandronumHostTools C CXX)

set(E "${CMAKE_CURRENT_SOURCE_DIR}/../..")

# The engine's top-level CMakeLists defines this macro; its library folders call it.
macro(make_release_only)
	set(CMAKE_C_FLAGS_MINSIZEREL ${CMAKE_C_FLAGS_RELEASE})
	set(CMAKE_C_FLAGS_RELWITHDEBINFO ${CMAKE_C_FLAGS_RELEASE})
	set(CMAKE_CXX_FLAGS_MINSIZEREL ${CMAKE_CXX_FLAGS_RELEASE})
	set(CMAKE_CXX_FLAGS_RELWITHDEBINFO ${CMAKE_CXX_FLAGS_RELEASE})
endmacro()

if(MSVC)
	add_definitions(-D_CRT_SECURE_NO_WARNINGS -D_CRT_NONSTDC_NO_DEPRECATE)
endif()

add_subdirectory("${E}/zlib" zlib)
set(ZLIB_INCLUDE_DIR "${E}/zlib")
set(ZLIB_LIBRARIES z)
add_subdirectory("${E}/bzip2" bzip2)
set(BZIP2_INCLUDE_DIR "${E}/bzip2")
set(BZIP2_LIBRARIES bz2)
add_subdirectory("${E}/lzma" lzma)
set(LZMA_INCLUDE_DIR "${E}/lzma/C")

add_subdirectory("${E}/tools/lemon" lemon)
add_subdirectory("${E}/tools/re2c" re2c)
add_subdirectory("${E}/tools/zipdir" zipdir)
