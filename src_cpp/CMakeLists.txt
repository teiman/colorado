cmake_minimum_required(VERSION 3.16)
project(colorado VERSION 1.0 LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

# Find SDL2 (uses SDL2's own cmake config which defines SDL2::SDL2 targets)
find_package(SDL2 REQUIRED CONFIG)

# Find OpenGL
find_package(OpenGL REQUIRED)

# Sources
set(SOURCES
    main.cpp
    gl_renderer.cpp
    bsp_parser.cpp
    bsp_mesh.cpp
    lightmap_atlas.cpp
    mdl_parser.cpp
    dem_parser.cpp
    protocol_parser.cpp
    dem_player.cpp
    camera.cpp
    entity_renderer.cpp
    particle_engine.cpp
    pak_reader.cpp
)

set(HEADERS
    gl_renderer.h
    bsp_parser.h
    bsp_mesh.h
    lightmap_atlas.h
    mdl_parser.h
    dem_parser.h
    protocol_parser.h
    dem_player.h
    camera.h
    entity_renderer.h
    particle_engine.h
    pak_reader.h
    quake_palette.h
    math_utils.h
)

add_executable(colorado ${SOURCES} ${HEADERS})

# Link using imported targets (SDL2::SDL2 provides include dirs automatically)
target_link_libraries(colorado PRIVATE SDL2::SDL2 SDL2::SDL2main OpenGL::GL)

# Copy SDL2 DLL on Windows
if(WIN32 AND TARGET SDL2::SDL2)
    add_custom_command(TARGET colorado POST_BUILD
        COMMAND ${CMAKE_COMMAND} -E copy_if_different
        $<TARGET_FILE:SDL2::SDL2> $<TARGET_FILE_DIR:colorado>
    )
endif()
