cmake_minimum_required(VERSION 3.25)

project(chrome_control_mcp VERSION 1.18.3 LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
set(CMAKE_AUTOMOC OFF)

option(ENABLE_ASAN_UBSAN "Enable AddressSanitizer and UndefinedBehaviorSanitizer" OFF)
option(ENABLE_TSAN "Enable ThreadSanitizer" OFF)
option(ENABLE_PCH "Enable precompiled headers for common Qt and STL headers" ON)
option(ENABLE_LTO "Enable interprocedural optimization (LTO) for Release builds" ON)
if(ENABLE_ASAN_UBSAN AND ENABLE_TSAN)
    message(FATAL_ERROR "ENABLE_ASAN_UBSAN and ENABLE_TSAN cannot be combined")
endif()

include(CheckCXXCompilerFlag)
set(CCMCP_IPO_SUPPORTED FALSE)
if(ENABLE_LTO AND NOT ENABLE_ASAN_UBSAN AND NOT ENABLE_TSAN)
    include(CheckIPOSupported)
    check_ipo_supported(RESULT CCMCP_IPO_SUPPORTED OUTPUT CCMCP_IPO_ERROR LANGUAGES CXX)
endif()

function(enable_project_quality target)
    if(MSVC)
        target_compile_options(${target} PRIVATE
            /W4 /WX /permissive- /utf-8 /GS /sdl /guard:cf
        )
        get_target_property(target_type ${target} TYPE)
        if(target_type STREQUAL "EXECUTABLE")
            target_link_options(${target} PRIVATE
                /GUARD:CF /DYNAMICBASE /HIGHENTROPYVA /NXCOMPAT
            )
        endif()
    elseif(CMAKE_CXX_COMPILER_ID MATCHES "Clang|GNU")
        target_compile_options(${target} PRIVATE
            -Wall -Wextra -Wpedantic -Wconversion -Wsign-conversion -Werror
            -Wformat=2 -Wformat-security -Wshadow -Wnull-dereference
            -Wnon-virtual-dtor -Woverloaded-virtual
            -fstack-protector-strong
        )
        check_cxx_compiler_flag(-ftrivial-auto-var-init=zero CCMCP_HAS_AUTO_VAR_INIT)
        if(CCMCP_HAS_AUTO_VAR_INIT)
            target_compile_options(${target} PRIVATE -ftrivial-auto-var-init=zero)
        endif()
        if(CMAKE_SYSTEM_NAME STREQUAL "Linux")
            check_cxx_compiler_flag(-fstack-clash-protection CCMCP_HAS_STACK_CLASH)
            if(CCMCP_HAS_STACK_CLASH)
                target_compile_options(${target} PRIVATE -fstack-clash-protection)
            endif()
            get_target_property(target_type ${target} TYPE)
            if(target_type STREQUAL "EXECUTABLE")
                target_link_options(${target} PRIVATE -Wl,-z,relro,-z,now -Wl,-z,noexecstack)
            endif()
        endif()
    endif()

    if(ENABLE_ASAN_UBSAN)
        if(MSVC)
            message(FATAL_ERROR "ENABLE_ASAN_UBSAN requires Clang or GCC")
        endif()
        target_compile_options(${target} PRIVATE
            -fsanitize=address,undefined -fno-omit-frame-pointer
            -fno-sanitize-recover=all
        )
        target_link_options(${target} PRIVATE
            -fsanitize=address,undefined -fno-sanitize-recover=all
        )
    elseif(ENABLE_TSAN)
        if(MSVC)
            message(FATAL_ERROR "ENABLE_TSAN requires Clang or GCC")
        endif()
        target_compile_options(${target} PRIVATE
            -fsanitize=thread -fno-omit-frame-pointer
            -fno-sanitize-recover=all
        )
        target_link_options(${target} PRIVATE
            -fsanitize=thread -fno-sanitize-recover=all
        )
    endif()
    if(CCMCP_IPO_SUPPORTED)
        set_property(TARGET ${target} PROPERTY INTERPROCEDURAL_OPTIMIZATION_RELEASE TRUE)
    endif()
endfunction()

find_package(Qt6 6.5 REQUIRED COMPONENTS Core Network)
find_package(Threads REQUIRED)

set(CCMCP_INCLUDE_DIR "${CMAKE_CURRENT_SOURCE_DIR}/include")
set(CCMCP_CORE_SOURCES
    src/browser_bridge.cpp
    src/browser_bridge_security.cpp
    src/browser_contract.cpp
    src/browser_control.cpp
    src/browser_extension_installer.cpp
    src/browser_policy.cpp
    src/browser_uploads.cpp
    src/clean_browser.cpp
    src/install_layout.cpp
    src/native_messaging.cpp
    src/updater.cpp
)

# "Which process is on the other end, and is it running our binary" is asked by
# both the pipe server and the relay, and answered with different calls on each
# platform. Each platform gets ONE implementation of that answer: the copies
# that used to live in the pipe and relay units drifted apart on Windows, where
# the in-process and out-of-process image-path calls disagree under the
# `current` junction, and nothing in the build could notice.
if(WIN32)
    set(CCMCP_BRIDGE_PIPE_SOURCE src/browser_bridge_pipe.cpp)
    set(CCMCP_BRIDGE_RELAY_SOURCE src/browser_bridge_relay.cpp)
    set(CCMCP_PROCESS_IDENTITY_SOURCE src/windows_process_identity.cpp)
    set(CCMCP_CLEAN_BROWSER_SOURCE src/clean_browser_win.cpp)
else()
    set(CCMCP_BRIDGE_PIPE_SOURCE src/browser_bridge_pipe_posix.cpp)
    set(CCMCP_BRIDGE_RELAY_SOURCE src/browser_bridge_relay_posix.cpp)
    set(CCMCP_PROCESS_IDENTITY_SOURCE src/posix_process_identity.cpp)
    set(CCMCP_CLEAN_BROWSER_SOURCE src/clean_browser_posix.cpp)
endif()
# The relay's stdio, frame decode, handshake and pump are identical on every
# platform; only connecting and watching the endpoint are not. The common half
# builds everywhere and the platform half beside it.
set(CCMCP_BRIDGE_RELAY_SOURCES
    ${CCMCP_BRIDGE_RELAY_SOURCE}
    src/browser_bridge_relay_common.cpp
)
# Likewise for the pipe server: the rendezvous record it publishes and defends,
# and the state it reports, are the same whatever the endpoint is.
set(CCMCP_BRIDGE_PIPE_SOURCES
    ${CCMCP_BRIDGE_PIPE_SOURCE}
    src/browser_bridge_pipe_common.cpp
)
list(APPEND CCMCP_CORE_SOURCES
    ${CCMCP_BRIDGE_PIPE_SOURCES}
    ${CCMCP_BRIDGE_RELAY_SOURCES}
    ${CCMCP_PROCESS_IDENTITY_SOURCE}
    ${CCMCP_CLEAN_BROWSER_SOURCE}
)

add_library(chrome_control_mcp_core STATIC ${CCMCP_CORE_SOURCES})
target_include_directories(chrome_control_mcp_core PUBLIC ${CCMCP_INCLUDE_DIR})
target_link_libraries(chrome_control_mcp_core PUBLIC Qt6::Core Qt6::Network Threads::Threads)
# The updater compares itself against published releases, so the version it
# reports has to be the one this build was cut from rather than a second copy
# of the number that someone can forget to raise.
target_compile_definitions(chrome_control_mcp_core PUBLIC
    CHROME_CONTROL_MCP_VERSION="${PROJECT_VERSION}"
)
enable_project_quality(chrome_control_mcp_core)
if(WIN32)
    target_link_libraries(chrome_control_mcp_core PUBLIC advapi32 shell32 user32)
    target_compile_definitions(chrome_control_mcp_core PUBLIC UNICODE _UNICODE)
elseif(APPLE)
    target_link_libraries(chrome_control_mcp_core PRIVATE proc)
else()
    target_compile_definitions(chrome_control_mcp_core PRIVATE _GNU_SOURCE)
endif()

add_executable(chrome_control_mcp
    src/main.cpp
    src/browser_mcp_tools.cpp
    src/mcp_dispatch.cpp
    src/mcp_entry.cpp
)
target_include_directories(chrome_control_mcp PRIVATE ${CCMCP_INCLUDE_DIR})
target_link_libraries(chrome_control_mcp PRIVATE chrome_control_mcp_core Qt6::Core)
enable_project_quality(chrome_control_mcp)
if(ENABLE_PCH)
    target_precompile_headers(chrome_control_mcp_core PRIVATE
        <QByteArray>
        <QJsonArray>
        <QJsonDocument>
        <QJsonObject>
        <QJsonValue>
        <QString>
        <QStringList>
        <string>
        <vector>
    )
endif()
if(WIN32)
    target_compile_definitions(chrome_control_mcp PRIVATE UNICODE _UNICODE)
elseif(APPLE)
    set_target_properties(chrome_control_mcp PROPERTIES
        INSTALL_RPATH "@loader_path/Frameworks"
    )
else()
    set_target_properties(chrome_control_mcp PROPERTIES
        INSTALL_RPATH "$ORIGIN"
    )
endif()

# The unpacked extension is staged beside the executable on EVERY build, not as a post-build
# step of the executable: that step runs only when the executable relinks, so a change to the
# extension alone built "successfully" and left Chrome loading the previous copy.
add_custom_target(stage_browser_extension ALL
    COMMAND ${CMAKE_COMMAND} -E remove_directory
            "$<TARGET_FILE_DIR:chrome_control_mcp>/extension"
    COMMAND ${CMAKE_COMMAND} -E copy_directory
            "${CMAKE_CURRENT_SOURCE_DIR}/browser/extension"
            "$<TARGET_FILE_DIR:chrome_control_mcp>/extension"
    COMMENT "Staging unpacked browser extension"
)
add_dependencies(stage_browser_extension chrome_control_mcp)
# The updater fetches releases over HTTPS, so the Qt TLS backend plugin has to
# travel with the executable. Which backend exists depends on how Qt was built
# (Schannel on Windows, SecureTransport on macOS, OpenSSL elsewhere), so ask the
# Qt package which ones it provides rather than hard-coding one and shipping an
# executable that cannot open a connection.
# Preference order per platform, most native first. Only ONE backend is shipped:
# the others carry runtime dependencies this package does not include -- the
# OpenSSL backend needs libssl, which is not staged on Windows or macOS -- and a
# plugin that cannot load is a confusing failure rather than a fallback.
if(WIN32)
    set(CCMCP_TLS_CANDIDATES
        Qt6::QSchannelBackendPlugin Qt6::QOpenSSLBackendPlugin)
elseif(APPLE)
    set(CCMCP_TLS_CANDIDATES
        Qt6::QSecureTransportBackendPlugin Qt6::QOpenSSLBackendPlugin)
else()
    set(CCMCP_TLS_CANDIDATES
        Qt6::QOpenSSLBackendPlugin Qt6::QTlsBackendOpenSSLPlugin)
endif()
set(CCMCP_TLS_PLUGIN_TARGETS "")
foreach(candidate ${CCMCP_TLS_CANDIDATES})
    if(TARGET ${candidate})
        set(CCMCP_TLS_PLUGIN_TARGETS ${candidate})
        break()
    endif()
endforeach()
if(NOT CCMCP_TLS_PLUGIN_TARGETS)
    message(WARNING
        "No Qt TLS backend plugin target was found; browser_update_check and "
        "browser_update_apply will not be able to reach the release host.")
endif()

if(WIN32)
    add_custom_command(TARGET chrome_control_mcp POST_BUILD
        COMMAND ${CMAKE_COMMAND} -E copy_if_different
                "$<TARGET_FILE:Qt6::Core>"
                "$<TARGET_FILE:Qt6::Network>"
                "$<TARGET_FILE_DIR:chrome_control_mcp>"
        COMMENT "Staging Qt runtime"
    )
endif()
foreach(plugin ${CCMCP_TLS_PLUGIN_TARGETS})
    add_custom_command(TARGET chrome_control_mcp POST_BUILD
        COMMAND ${CMAKE_COMMAND} -E make_directory
                "$<TARGET_FILE_DIR:chrome_control_mcp>/tls"
        COMMAND ${CMAKE_COMMAND} -E copy_if_different
                "$<TARGET_FILE:${plugin}>"
                "$<TARGET_FILE_DIR:chrome_control_mcp>/tls"
        COMMENT "Staging Qt TLS backend"
    )
endforeach()

install(TARGETS chrome_control_mcp RUNTIME DESTINATION .)
install(FILES "${CMAKE_CURRENT_SOURCE_DIR}/LICENSE" DESTINATION .)
if(WIN32)
    install(FILES "$<TARGET_FILE:Qt6::Core>" "$<TARGET_FILE:Qt6::Network>"
            DESTINATION .)
endif()
foreach(plugin ${CCMCP_TLS_PLUGIN_TARGETS})
    install(FILES "$<TARGET_FILE:${plugin}>" DESTINATION tls)
endforeach()
install(DIRECTORY "${CMAKE_CURRENT_SOURCE_DIR}/browser/extension/" DESTINATION extension)

include(CTest)
if(BUILD_TESTING)
    find_package(Qt6 6.5 REQUIRED COMPONENTS Test)

    function(configure_qt_test target)
        set_target_properties(${target} PROPERTIES AUTOMOC ON)
        target_include_directories(${target} PRIVATE ${CCMCP_INCLUDE_DIR})
        if(WIN32)
            target_compile_definitions(${target} PRIVATE UNICODE _UNICODE)
        elseif(NOT APPLE)
            target_compile_definitions(${target} PRIVATE _GNU_SOURCE)
        endif()
        enable_project_quality(${target})
        if(WIN32)
            add_custom_command(TARGET ${target} POST_BUILD
                COMMAND ${CMAKE_COMMAND} -E copy_if_different
                        "$<TARGET_FILE:Qt6::Core>" "$<TARGET_FILE_DIR:${target}>"
                COMMAND ${CMAKE_COMMAND} -E copy_if_different
                        "$<TARGET_FILE:Qt6::Test>" "$<TARGET_FILE_DIR:${target}>"
            )
        endif()
        # Two sinks: the file keeps the full log as an artifact, and stdout is
        # what ctest --output-on-failure can actually show. With the file alone a
        # CI failure prints the suite name and nothing else, which is how a macOS
        # failure in 1.5.2 arrived with no assertion to read.
        add_test(NAME ${target} COMMAND ${target} -o "${target}.txt,txt" -o "-,txt")
    endfunction()

    add_executable(test_browser_contract tests/test_browser_contract.cpp)
    target_link_libraries(test_browser_contract PRIVATE chrome_control_mcp_core Qt6::Core Qt6::Test)
    configure_qt_test(test_browser_contract)
    # The views over one capture: slimming, the snapshot's options and elision,
    # browser_find, browser_read's paging, and those through the session.
    add_executable(test_browser_views tests/test_browser_views.cpp)
    target_link_libraries(test_browser_views PRIVATE chrome_control_mcp_core Qt6::Core Qt6::Test)
    configure_qt_test(test_browser_views)
    # Windows only: the question it answers -- does a junction make one file
    # look like two processes -- does not exist where the install layout uses
    # a symbolic link and both sides already resolve it.
    if(WIN32)
        add_executable(test_windows_process_identity tests/test_windows_process_identity.cpp)
        target_link_libraries(test_windows_process_identity PRIVATE chrome_control_mcp_core Qt6::Core Qt6::Test)
        configure_qt_test(test_windows_process_identity)
    endif()

    add_executable(test_native_messaging tests/test_native_messaging.cpp)
    target_link_libraries(test_native_messaging PRIVATE chrome_control_mcp_core Qt6::Core Qt6::Test)
    configure_qt_test(test_native_messaging)

    add_executable(test_browser_bridge tests/test_browser_bridge.cpp)
    target_link_libraries(test_browser_bridge PRIVATE chrome_control_mcp_core Qt6::Core Qt6::Test)
    configure_qt_test(test_browser_bridge)

    add_executable(test_install_layout tests/test_install_layout.cpp)
    target_link_libraries(test_install_layout PRIVATE chrome_control_mcp_core Qt6::Core Qt6::Test)
    configure_qt_test(test_install_layout)

    add_executable(test_updater tests/test_updater.cpp)
    target_link_libraries(test_updater PRIVATE chrome_control_mcp_core Qt6::Core Qt6::Network Qt6::Test)
    configure_qt_test(test_updater)
    if(WIN32)
        add_custom_command(TARGET test_updater POST_BUILD
            COMMAND ${CMAKE_COMMAND} -E copy_if_different
                    "$<TARGET_FILE:Qt6::Network>" "$<TARGET_FILE_DIR:test_updater>"
        )
    endif()

    add_executable(test_browser_extension_installer tests/test_browser_extension_installer.cpp)
    target_link_libraries(test_browser_extension_installer PRIVATE chrome_control_mcp_core Qt6::Core Qt6::Test)
    target_compile_definitions(test_browser_extension_installer PRIVATE
        CHROME_CONTROL_MCP_REPO_ROOT="${CMAKE_CURRENT_SOURCE_DIR}"
    )
    configure_qt_test(test_browser_extension_installer)

    add_executable(test_browser_uploads tests/test_browser_uploads.cpp)
    target_link_libraries(test_browser_uploads PRIVATE chrome_control_mcp_core Qt6::Core Qt6::Test)
    configure_qt_test(test_browser_uploads)

    add_executable(test_browser_bridge_security tests/test_browser_bridge_security.cpp)
    target_link_libraries(test_browser_bridge_security PRIVATE chrome_control_mcp_core Qt6::Core Qt6::Test)
    configure_qt_test(test_browser_bridge_security)

    add_executable(test_browser_bridge_pipe tests/test_browser_bridge_pipe.cpp)
    target_link_libraries(test_browser_bridge_pipe PRIVATE chrome_control_mcp_core Qt6::Core Qt6::Test Threads::Threads)
    configure_qt_test(test_browser_bridge_pipe)

    add_executable(test_browser_bridge_relay
        tests/test_browser_bridge_relay.cpp
        src/browser_mcp_tools.cpp
        src/mcp_dispatch.cpp
    )
    target_link_libraries(test_browser_bridge_relay PRIVATE chrome_control_mcp_core Qt6::Core Qt6::Test Threads::Threads)
    configure_qt_test(test_browser_bridge_relay)

    add_executable(test_browser_mcp_server
        tests/test_browser_mcp_server.cpp
        src/browser_mcp_tools.cpp
        src/mcp_dispatch.cpp
    )
    target_link_libraries(test_browser_mcp_server PRIVATE
        chrome_control_mcp_core Qt6::Core Qt6::Test
    )
    configure_qt_test(test_browser_mcp_server)

    add_executable(test_fuzz_smoke
        tests/test_fuzz_smoke.cpp
        tests/fuzz_native_messaging.cpp
    )
    target_link_libraries(test_fuzz_smoke PRIVATE
        chrome_control_mcp_core Qt6::Core Qt6::Test
    )
    configure_qt_test(test_fuzz_smoke)

    find_program(NODE_EXECUTABLE NAMES node REQUIRED)
    add_test(NAME test_browser_extension_pure
        COMMAND "${NODE_EXECUTABLE}" --test
                "${CMAKE_CURRENT_SOURCE_DIR}/tests/test_browser_extension_pure.mjs"
    )
    set_tests_properties(test_browser_extension_pure PROPERTIES TIMEOUT 120)

    add_test(NAME test_browser_extension_recording
        COMMAND "${NODE_EXECUTABLE}" --test
                "${CMAKE_CURRENT_SOURCE_DIR}/tests/test_browser_extension_recording.mjs"
    )
    set_tests_properties(test_browser_extension_recording PROPERTIES TIMEOUT 120)

    # The encoder half, loaded for real rather than stubbed: the suite above
    # stands in for this document, so nothing ran its code until this existed.
    add_test(NAME test_browser_extension_offscreen
        COMMAND "${NODE_EXECUTABLE}" --test
                "${CMAKE_CURRENT_SOURCE_DIR}/tests/test_browser_extension_offscreen.mjs"
    )
    set_tests_properties(test_browser_extension_offscreen PROPERTIES TIMEOUT 120)

    add_test(NAME test_browser_extension_multisession
        COMMAND "${NODE_EXECUTABLE}" --test
                "${CMAKE_CURRENT_SOURCE_DIR}/tests/test_browser_extension_multisession.mjs"
    )
    set_tests_properties(test_browser_extension_multisession PROPERTIES TIMEOUT 120)

    add_test(NAME test_browser_extension_session
        COMMAND "${NODE_EXECUTABLE}" --test
                "${CMAKE_CURRENT_SOURCE_DIR}/tests/test_browser_extension_session.mjs"
    )
    set_tests_properties(test_browser_extension_session PROPERTIES TIMEOUT 120)

    add_test(NAME test_browser_extension_transport
        COMMAND "${NODE_EXECUTABLE}" --test
                "${CMAKE_CURRENT_SOURCE_DIR}/tests/test_browser_extension_transport.mjs"
    )
    set_tests_properties(test_browser_extension_transport PROPERTIES TIMEOUT 120)

    # Ctrl+T, popups, drag in and out, release, park and resume, idle, file choosers: most of
    # 1.8.0's tab handling. It shipped running only under npm run test:js, which CI never calls.
    add_test(NAME test_browser_extension_tabs
        COMMAND "${NODE_EXECUTABLE}" --test
                "${CMAKE_CURRENT_SOURCE_DIR}/tests/test_browser_extension_tabs.mjs"
    )
    set_tests_properties(test_browser_extension_tabs PROPERTIES TIMEOUT 120)

    # Each agent's own clipboard: copy, cut and paste chords never sent to Chrome as keys, one agent
    # never reaching another's, page clipboard calls honoured only inside the agent's own commands.
    add_test(NAME test_browser_extension_clipboard
        COMMAND "${NODE_EXECUTABLE}" --test
                "${CMAKE_CURRENT_SOURCE_DIR}/tests/test_browser_extension_clipboard.mjs"
    )
    set_tests_properties(test_browser_extension_clipboard PROPERTIES TIMEOUT 120)

    # The extension says its version on attach, and reloads itself for a newer installed copy only
    # while nobody is using it, and only once per version.
    add_test(NAME test_browser_extension_versions
        COMMAND "${NODE_EXECUTABLE}" --test
                "${CMAKE_CURRENT_SOURCE_DIR}/tests/test_browser_extension_versions.mjs"
    )
    set_tests_properties(test_browser_extension_versions PROPERTIES TIMEOUT 120)

    # What of a page reaches the agent: nothing of one the origin policy blocks, however the tab
    # came to be on it; unseen words marked; sign-in secrets only when asked for.
    add_test(NAME test_browser_extension_exposure
        COMMAND "${NODE_EXECUTABLE}" --test
                "${CMAKE_CURRENT_SOURCE_DIR}/tests/test_browser_extension_exposure.mjs"
    )
    set_tests_properties(test_browser_extension_exposure PROPERTIES TIMEOUT 120)

    # The content of frames that share the page's process: shown, acted on and waited for.
    add_test(NAME test_browser_extension_frames
        COMMAND "${NODE_EXECUTABLE}" --test --test-force-exit
                "${CMAKE_CURRENT_SOURCE_DIR}/tests/test_browser_extension_frames.mjs"
    )
    set_tests_properties(test_browser_extension_frames PROPERTIES TIMEOUT 120)
    add_test(NAME test_browser_extension_large
        COMMAND "${NODE_EXECUTABLE}" --test --test-force-exit
                "${CMAKE_CURRENT_SOURCE_DIR}/tests/test_browser_extension_large.mjs"
    )
    set_tests_properties(test_browser_extension_large PROPERTIES TIMEOUT 120)

    # Waits that look in frames, and commands that are given up on before they are done.
    add_test(NAME test_browser_extension_waits
        COMMAND "${NODE_EXECUTABLE}" --test --test-force-exit
                "${CMAKE_CURRENT_SOURCE_DIR}/tests/test_browser_extension_waits.mjs"
    )
    set_tests_properties(test_browser_extension_waits PROPERTIES TIMEOUT 120)

    # What a navigation is reported as when it does not simply open its page.
    add_test(NAME test_browser_extension_navigation
        COMMAND "${NODE_EXECUTABLE}" --test
                "${CMAKE_CURRENT_SOURCE_DIR}/tests/test_browser_extension_navigation.mjs"
    )
    set_tests_properties(test_browser_extension_navigation PROPERTIES TIMEOUT 120)

    # A page that never answers fails the command that asked, and holds up nothing else.
    add_test(NAME test_browser_extension_silence
        COMMAND "${NODE_EXECUTABLE}" --test
                "${CMAKE_CURRENT_SOURCE_DIR}/tests/test_browser_extension_silence.mjs"
    )
    set_tests_properties(test_browser_extension_silence PROPERTIES TIMEOUT 120)

    # Requests blocked or answered in the server's place: which rule decides, what a rule may never
    # say, and that every request Chrome holds is let go in the session that holds it.
    add_test(NAME test_browser_extension_routes
        COMMAND "${NODE_EXECUTABLE}" --test
                "${CMAKE_CURRENT_SOURCE_DIR}/tests/test_browser_extension_routes.mjs"
    )
    set_tests_properties(test_browser_extension_routes PROPERTIES TIMEOUT 120)

    # The benchmark's statistics: an interval is as wide as it says, and two samples of one thing are
    # not called different.
    add_test(NAME test_bench_stats
        COMMAND "${NODE_EXECUTABLE}" --test
                "${CMAKE_CURRENT_SOURCE_DIR}/tests/test_bench_stats.mjs"
    )
    set_tests_properties(test_bench_stats PROPERTIES TIMEOUT 120)

    # Each Chrome profile's instance says which profile it is -- its name, else its account email,
    # else a stable generated name -- and answers the server's profileState and findTab.
    add_test(NAME test_browser_extension_profiles
        COMMAND "${NODE_EXECUTABLE}" --test
                "${CMAKE_CURRENT_SOURCE_DIR}/tests/test_browser_extension_profiles.mjs"
    )
    set_tests_properties(test_browser_extension_profiles PROPERTIES TIMEOUT 120)

    # A browser_upload's file staged in the page as its pieces arrive, never whole in the worker,
    # and let go of whenever the upload ends.
    add_test(NAME test_browser_extension_uploads
        COMMAND "${NODE_EXECUTABLE}" --test
                "${CMAKE_CURRENT_SOURCE_DIR}/tests/test_browser_extension_uploads.mjs"
    )
    set_tests_properties(test_browser_extension_uploads PROPERTIES TIMEOUT 120)

    # Two applications through one extension: Chrome Control MCP's native host and S.A.K.
    # Utility's, each with its own sessions, tabs and replies, and S.A.K.'s host, when it is not
    # installed, asked for rarely and silently.
    add_test(NAME test_browser_extension_hosts
        COMMAND "${NODE_EXECUTABLE}" --test
                "${CMAKE_CURRENT_SOURCE_DIR}/tests/test_browser_extension_hosts.mjs"
    )
    set_tests_properties(test_browser_extension_hosts PROPERTIES TIMEOUT 120)

    # The report on a page's speed, made from traces whose times are set by hand.
    add_test(NAME test_browser_extension_performance
        COMMAND "${NODE_EXECUTABLE}" --test
                "${CMAKE_CURRENT_SOURCE_DIR}/tests/test_browser_extension_performance.mjs"
    )
    set_tests_properties(test_browser_extension_performance PROPERTIES TIMEOUT 120)

    # What browser_audit makes of a page's faults, one at a time.
    add_test(NAME test_browser_extension_audit
        COMMAND "${NODE_EXECUTABLE}" --test
                "${CMAKE_CURRENT_SOURCE_DIR}/tests/test_browser_extension_audit.mjs"
    )
    set_tests_properties(test_browser_extension_audit PROPERTIES TIMEOUT 120)

    # What a page did before the session was attached to it, and meanwhile.
    add_test(NAME test_browser_extension_earlier
        COMMAND "${NODE_EXECUTABLE}" --test
                "${CMAKE_CURRENT_SOURCE_DIR}/tests/test_browser_extension_earlier.mjs"
    )
    set_tests_properties(test_browser_extension_earlier PROPERTIES TIMEOUT 120)

    # What browser_performance counts of a page's memory, and what it calls new.
    add_test(NAME test_browser_extension_memory
        COMMAND "${NODE_EXECUTABLE}" --test
                "${CMAKE_CURRENT_SOURCE_DIR}/tests/test_browser_extension_memory.mjs"
    )
    set_tests_properties(test_browser_extension_memory PROPERTIES TIMEOUT 120)

    # Every version string agrees, and the version being shipped has its changelog entry and
    # release note -- checked on each push, not first discovered by the release workflow.
    add_test(NAME test_release_versions
        COMMAND "${NODE_EXECUTABLE}" --test
                "${CMAKE_CURRENT_SOURCE_DIR}/tests/test_release_versions.mjs"
    )
    set_tests_properties(test_release_versions PROPERTIES TIMEOUT 120)

    # The Chrome Web Store package and its publishing, against a recorded API.
    add_test(NAME test_store_publish
        COMMAND "${NODE_EXECUTABLE}" --test
                "${CMAKE_CURRENT_SOURCE_DIR}/tests/test_store_publish.mjs"
    )
    set_tests_properties(test_store_publish PROPERTIES TIMEOUT 120)

    add_test(NAME test_vscode_payload
        COMMAND "${NODE_EXECUTABLE}" --test
                "${CMAKE_CURRENT_SOURCE_DIR}/tests/test_vscode_payload.mjs"
    )
    set_tests_properties(test_vscode_payload PROPERTIES TIMEOUT 120)

    # browser_extension_install / _status / _uninstall against a REAL registration, driven
    # through the built server. Nothing had ever run the uninstall tool: the live suite cannot
    # remove the registration it is using, and the unit tests stop at the installer class. It
    # takes the binary's path because it is the packaged tool surface under test, not a library.
    add_test(NAME test_extension_install_cycle
        COMMAND "${NODE_EXECUTABLE}" --test
                "${CMAKE_CURRENT_SOURCE_DIR}/tests/test_extension_install_cycle.mjs"
    )
    # In the environment rather than on the command line: node --test reads a positional
    # argument as another test file, and would try to run the .exe as one.
    set_tests_properties(test_extension_install_cycle PROPERTIES
        TIMEOUT 180
        ENVIRONMENT "CHROME_CONTROL_MCP_TEST_EXECUTABLE=$<TARGET_FILE:chrome_control_mcp>"
    )

    # Separate browsers, from the call that asks for one to the deletion of its
    # profile, through the built server, its relay and a stand-in for Chrome. The
    # stand-in is called what Chrome is, since the server checks what started a
    # relay, and is in a folder of its own, for its neighbors' sake.
    add_executable(fake_browser tests/fake_browser.cpp)
    target_link_libraries(fake_browser PRIVATE chrome_control_mcp_core Qt6::Core Threads::Threads)
    target_include_directories(fake_browser PRIVATE ${CCMCP_INCLUDE_DIR})
    set_target_properties(fake_browser PROPERTIES
        OUTPUT_NAME chrome
        RUNTIME_OUTPUT_DIRECTORY "${CMAKE_CURRENT_BINARY_DIR}/fake_browser/$<CONFIG>"
    )
    if(WIN32)
        target_compile_definitions(fake_browser PRIVATE UNICODE _UNICODE)
        add_custom_command(TARGET fake_browser POST_BUILD
            COMMAND ${CMAKE_COMMAND} -E copy_if_different
                    "$<TARGET_FILE:Qt6::Core>" "$<TARGET_FILE_DIR:fake_browser>"
        )
    endif()
    enable_project_quality(fake_browser)
    add_test(NAME test_clean_browser
        COMMAND "${NODE_EXECUTABLE}" --test
                "${CMAKE_CURRENT_SOURCE_DIR}/tests/test_clean_browser.mjs"
    )
    set_tests_properties(test_clean_browser PROPERTIES
        TIMEOUT 300
        ENVIRONMENT "CHROME_CONTROL_MCP_TEST_EXECUTABLE=$<TARGET_FILE:chrome_control_mcp>;CHROME_CONTROL_MCP_FAKE_BROWSER=$<TARGET_FILE:fake_browser>"
    )
endif()
