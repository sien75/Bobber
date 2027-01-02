const std = @import("std");

pub fn build(b: *std.Build) void {
    const target = b.standardTargetOptions(.{});
    const mode = b.option(std.builtin.OptimizeMode, "optimize", "Optimization mode") orelse .safe;
    const sqlite = b.dependency("sqlite", .{});
    const assets = b.addSystemCommand(&.{"python3"});
    assets.addFileArg(b.path("assets.py"));
    assets.addFileArg(b.path("src/browser/index.html"));
    assets.addFileArg(b.path("src/help.txt"));
    const generated = assets.addOutputDirectoryArg("assets");
    const root = b.createModule(.{
        .root_source_file = b.path("src/main.zig"),
        .target = target,
        .optimize = mode,
        .link_libc = true,
        .strip = mode != .debug,
    });
    for ([_][]const u8{ "home", "home.br", "home.gz", "csp" }) |name| {
        root.addAnonymousImport(name, .{ .root_source_file = generated.path(b, name) });
    }
    root.addCSourceFile(.{
        .file = sqlite.path("sqlite-amalgamation-3510100/sqlite3.c"),
        .flags = &.{ "-Os", "-DSQLITE_THREADSAFE=1", "-DSQLITE_OMIT_LOAD_EXTENSION", "-DSQLITE_ENABLE_FTS5", "-DSQLITE_ENABLE_RTREE", "-DSQLITE_ENABLE_COLUMN_METADATA", "-DSQLITE_ENABLE_MATH_FUNCTIONS", "-DSQLITE_ENABLE_DBSTAT_VTAB" },
    });
    const exe = b.addExecutable(.{ .name = "bobber", .root_module = root });
    b.installArtifact(exe);
    const test_step = b.step("test", "Run isolated CLI and local server tests");
    const tests = b.addSystemCommand(&.{"python3"});
    tests.addFileArg(b.path("test/projects.py"));
    tests.addArtifactArg(exe);
    test_step.dependOn(&tests.step);
}
