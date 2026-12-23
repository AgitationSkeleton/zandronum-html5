# [zhtml5] Zandronum HTML5: the Emscripten build of Zandronum 3.3-alpha (r260925-2352), for
# MM8BDM and the 3.3 servers. Same layout as engine/web (the 3.2.1 build); gl4es is shared
# from engine/gl4es; zstd (the 3.3 netcode needs it) is vendored in engine33/zstd.
#
#   tools/build_engine.ps1 builds the native host tools (web/host) and the
#   pk3s first, then:
#   emcmake cmake -S engine/web -B build/engine-release -G Ninja -DHOST_TOOLS=build/host
#   cmake --build build/engine-release
#
# Output: zandronum.js + zandronum.wasm (ES module factory `createZandronum`).
# Software renderer only (NO_GL), no assembly (NOASM), no SDL: the browser
# platform layer is src/web/ (canvas, input, the frame loop) and sound is
# OpenAL (Emscripten's runs on Web Audio). The page makes a fresh instance for
# every game, so the engine never has to be re-entrant.

cmake_minimum_required(VERSION 3.13)
project(ZandronumWeb C CXX)

if(NOT DEFINED EMSCRIPTEN)
	message(FATAL_ERROR "engine/web is the Emscripten build; configure it with emcmake")
endif()
if(NOT HOST_TOOLS)
	message(FATAL_ERROR "HOST_TOOLS: the folder of the native lemon/re2c build (tools/build_host.cmd)")
endif()

set(E "${CMAKE_CURRENT_SOURCE_DIR}/..")
set(S "${E}/src")
find_package(Python3 REQUIRED COMPONENTS Interpreter)

# The engine's library folders call this (it lives in the engine's top-level CMakeLists).
macro(make_release_only)
	set(CMAKE_C_FLAGS_MINSIZEREL ${CMAKE_C_FLAGS_RELEASE})
	set(CMAKE_C_FLAGS_RELWITHDEBINFO ${CMAKE_C_FLAGS_RELEASE})
	set(CMAKE_CXX_FLAGS_MINSIZEREL ${CMAKE_CXX_FLAGS_RELEASE})
	set(CMAKE_CXX_FLAGS_RELWITHDEBINFO ${CMAKE_CXX_FLAGS_RELEASE})
endmacro()

# C++ exceptions are the engine's error handling (CRecoverableError...): native
# WebAssembly exceptions, everywhere, so every object agrees.
set(WEB_EH "-fwasm-exceptions")
set(CMAKE_C_FLAGS "${CMAKE_C_FLAGS} ${WEB_EH} -Wno-everything")
set(CMAKE_CXX_FLAGS "${CMAKE_CXX_FLAGS} ${WEB_EH}")

# ---- the engine's own libraries ------------------------------------------------

add_subdirectory("${E}/zlib" zlib)
add_subdirectory("${E}/bzip2" bzip2)
add_subdirectory("${E}/lzma" lzma)
add_subdirectory("${E}/jpeg-6b" jpeg-6b)
add_subdirectory("${E}/game-music-emu" game-music-emu)
add_subdirectory("${E}/dumb" dumb)
add_subdirectory("${E}/GeoIP" GeoIP)

# zstd: 3.3 compresses big datagrams with it, against a dictionary in zandronum.pk3 (network.cpp)
file(GLOB ZSTD_SOURCES "${E}/zstd/common/*.c" "${E}/zstd/compress/*.c" "${E}/zstd/decompress/*.c")
add_library(zstd STATIC ${ZSTD_SOURCES})
target_compile_definitions(zstd PRIVATE ZSTD_DISABLE_ASM ZSTD_MULTITHREAD=0)

# gdtoa: arith.h and gd_qnan.h describe the target's floating point, so they
# are made by running arithchk and qnan as WebAssembly (under node).
set(GDTOA_GEN "${CMAKE_CURRENT_BINARY_DIR}/gdtoa")
add_executable(arithchk "${E}/gdtoa/arithchk.c")
add_custom_command(OUTPUT "${GDTOA_GEN}/arith.h"
	COMMAND ${CMAKE_COMMAND} -E make_directory "${GDTOA_GEN}"
	COMMAND ${CMAKE_CROSSCOMPILING_EMULATOR} $<TARGET_FILE:arithchk> > "${GDTOA_GEN}/arith.h"
	DEPENDS arithchk VERBATIM)
add_executable(qnan "${E}/gdtoa/qnan.c" "${GDTOA_GEN}/arith.h")
target_include_directories(qnan PRIVATE "${GDTOA_GEN}" "${E}/gdtoa")
add_custom_command(OUTPUT "${GDTOA_GEN}/gd_qnan.h"
	COMMAND ${CMAKE_CROSSCOMPILING_EMULATOR} $<TARGET_FILE:qnan> > "${GDTOA_GEN}/gd_qnan.h"
	DEPENDS qnan VERBATIM)
add_library(gdtoa STATIC "${E}/gdtoa/dmisc.c" "${E}/gdtoa/dtoa.c" "${E}/gdtoa/misc.c"
	"${GDTOA_GEN}/arith.h" "${GDTOA_GEN}/gd_qnan.h")
target_include_directories(gdtoa PRIVATE "${GDTOA_GEN}" "${E}/gdtoa")
target_compile_definitions(gdtoa PRIVATE INFNAN_CHECK MULTIPLE_THREADS)

# ---- generated sources ---------------------------------------------------------

set(GEN "${CMAKE_CURRENT_BINARY_DIR}/gen")
file(MAKE_DIRECTORY "${GEN}/network")

# lemon wants lempar.c next to its executable (the host build copies it there).
add_custom_command(OUTPUT "${GEN}/xlat_parser.c" "${GEN}/xlat_parser.h"
	COMMAND ${CMAKE_COMMAND} -E copy_if_different "${S}/xlat/xlat_parser.y" "${GEN}/xlat_parser.y"
	COMMAND "${HOST_TOOLS}/lemon/lemon" xlat_parser.y
	WORKING_DIRECTORY "${GEN}"
	DEPENDS "${S}/xlat/xlat_parser.y")

add_custom_command(OUTPUT "${GEN}/sc_man_scanner.h"
	COMMAND "${HOST_TOOLS}/re2c/re2c" --no-generation-date -s -o "${GEN}/sc_man_scanner.h" "${S}/sc_man_scanner.re"
	DEPENDS "${S}/sc_man_scanner.re")

# The network protocol's server commands (generated into our build folder, not the source tree).
file(GLOB PROTOCOL_SPECS "${E}/protocolspec/*.txt" "${E}/protocolspec/generator/*.py")
add_custom_command(OUTPUT "${GEN}/network/servercommands.cpp" "${GEN}/network/servercommands.h"
	COMMAND "${Python3_EXECUTABLE}" "${E}/protocolspec/generator/codegenerator.py"
		--spec "${E}/protocolspec/spec.txt"
		--source "${GEN}/network/servercommands.cpp"
		--header "${GEN}/network/servercommands.h"
	WORKING_DIRECTORY "${E}/protocolspec/generator"
	DEPENDS ${PROTOCOL_SPECS})

# DMXOPL3 (sneakernets, MIT): the "OPL3 (DMXOPL)" MIDI device's instrument bank, compiled in.
set(DMXOPL "${S}/sound/dmxopl/GENMIDI.op2")
file(READ "${DMXOPL}" DMXOPL_HEX HEX)
string(REGEX REPLACE "([0-9a-f][0-9a-f])" "0x\\1," DMXOPL_BYTES "${DMXOPL_HEX}")
file(SIZE "${DMXOPL}" DMXOPL_SIZE)
file(WRITE "${GEN}/dmxopl_genmidi.c.new"
	"/* generated from sound/dmxopl/GENMIDI.op2 (DMXOPL3 by sneakernets, MIT) */\n"
	"const unsigned char zhtml5_dmxopl_genmidi[] = { ${DMXOPL_BYTES} };\n"
	"const unsigned int zhtml5_dmxopl_genmidi_size = ${DMXOPL_SIZE};\n")
configure_file("${GEN}/dmxopl_genmidi.c.new" "${GEN}/dmxopl_genmidi.c" COPYONLY)
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${DMXOPL}")

# ---- the engine ----------------------------------------------------------------

include("${CMAKE_CURRENT_SOURCE_DIR}/sources.cmake")
# The GL renderer on WebGL through gl4es (engine/gl4es); OFF builds the
# software renderer alone.
option(ZHTML5_GL "Build the GL renderer (WebGL through gl4es)" ON)
if(ZHTML5_GL)
	list(APPEND ZAN_SOURCES ${ZAN_GL_SOURCES})
else()
	list(APPEND ZAN_SOURCES ${ZAN_NOGL_SOURCES})
endif()
list(TRANSFORM ZAN_SOURCES PREPEND "${S}/")
# (zzautozend.cpp must stay last: autosegs.h)
list(REMOVE_ITEM ZAN_SOURCES "${S}/zzautozend.cpp")
list(APPEND ZAN_SOURCES "${S}/zzautozend.cpp")

add_executable(zandronum ${ZAN_SOURCES} "${GEN}/network/servercommands.cpp" "${GEN}/dmxopl_genmidi.c")
set_target_properties(zandronum PROPERTIES SUFFIX ".js")
set_source_files_properties("${S}/xlat/parse_xlat.cpp" PROPERTIES OBJECT_DEPENDS "${GEN}/xlat_parser.c")
set_source_files_properties("${S}/sc_man.cpp" PROPERTIES OBJECT_DEPENDS "${GEN}/sc_man_scanner.h")

target_include_directories(zandronum PRIVATE
	"${GEN}" "${S}" "${S}/web"
	"${S}/g_doom" "${S}/g_heretic" "${S}/g_hexen" "${S}/g_raven" "${S}/g_strife" "${S}/g_shared"
	"${S}/huffman" "${S}/oplsynth" "${S}/sound" "${S}/textures" "${S}/thingdef" "${S}/timidity" "${S}/xlat"
	"${S}/sdl"
	"${E}/gdtoa" "${GDTOA_GEN}" "${E}/dumb/include" "${E}/rnnoise" "${E}/upnpnat"
	"${E}/zstd" "${E}/zlib" "${CMAKE_CURRENT_BINARY_DIR}/zlib" "${E}/bzip2" "${E}/lzma/C" "${E}/jpeg-6b" "${E}/game-music-emu")

if(ZHTML5_GL)
	# gl4es: OpenGL 1.x/2.x on OpenGL ES 2 (WebGL 1), as a static library; the
	# context is ours (sdl/sdlglvideo.cpp), so no X11, EGL or loader.
	set(GL4ES_AS_LIB ON CACHE BOOL "" FORCE)
	set(NOX11 ON CACHE BOOL "" FORCE)
	set(NOEGL ON CACHE BOOL "" FORCE)
	set(STATICLIB ON CACHE BOOL "" FORCE)
	set(NO_GBM ON CACHE BOOL "" FORCE)
	set(NO_INIT_CONSTRUCTOR ON CACHE BOOL "" FORCE)
	set(DEFAULT_ES 2 CACHE STRING "" FORCE)
	add_subdirectory("${E}/../engine/gl4es" gl4es)
	target_include_directories(zandronum PRIVATE "${E}/../engine/gl4es/include")
	target_link_libraries(zandronum PRIVATE GL)
else()
	target_compile_definitions(zandronum PRIVATE NO_GL=1)
endif()

target_compile_definitions(zandronum PRIVATE
	ZHTML5=1 NOASM NO_GTK=1 NO_SERVER_GUI=1 NO_FMOD=1 DISABLE_SSE
	stricmp=strcasecmp strnicmp=strncasecmp __forceinline=inline)

# (quiet, except passing a class through "...": WebAssembly passes those by
# reference, so it breaks silently where x86 happened to work)
set(ZAN_CXX_WARNINGS -Wno-everything -Wclass-varargs)
target_compile_options(zandronum PRIVATE
	$<$<COMPILE_LANGUAGE:CXX>:-std=c++14 -fno-rtti>
	"-sUSE_SQLITE3=1"
	${ZAN_CXX_WARNINGS})

target_link_libraries(zandronum PRIVATE gdtoa dumb lzma GeoIP gme jpeg bz2 z zstd)

set(ZAN_LINK
	"-sUSE_SQLITE3=1" "-lopenal" "-lidbfs.js"
	"-sMODULARIZE=1" "-sEXPORT_ES6=1" "-sEXPORT_NAME=createZandronum"
	"-sENVIRONMENT=web"
	"-sINVOKE_RUN=0" "-sEXIT_RUNTIME=0"
	"-sALLOW_MEMORY_GROWTH=1" "-sINITIAL_MEMORY=128MB" "-sMAXIMUM_MEMORY=2GB" "-sSTACK_SIZE=4MB"
	"-sFORCE_FILESYSTEM=1" "-sSUPPORT_LONGJMP=wasm"
	"-Wl,--wrap=exit"
	# (FULL_ES2: gl4es draws from client-side arrays; big ones, e.g. Doom 4
	# Vanilla's, need more than the 2 MB default temporary buffer)
	"-sFULL_ES2=1" "-sMAX_WEBGL_VERSION=2" "-sGL_MAX_TEMP_BUFFER_SIZE=67108864"
	"-sDEFAULT_LIBRARY_FUNCS_TO_INCLUDE=['$specialHTMLTargets']"
	"-sEXPORTED_RUNTIME_METHODS=['FS','IDBFS','ENV','callMain','ccall','cwrap','UTF8ToString','HEAPU8']"
	"-sEXPORTED_FUNCTIONS=['_main','_malloc','_free']")
if(CMAKE_BUILD_TYPE STREQUAL "Debug")
	list(APPEND ZAN_LINK "-sASSERTIONS=2" "-gsource-map")
else()
	list(APPEND ZAN_LINK "-sASSERTIONS=0")
endif()
target_link_options(zandronum PRIVATE ${ZAN_LINK})
