const std = @import("std");
const c = std.c;
const store = @import("store.zig");
const db = @import("sql.zig");
const service = @import("service.zig");
const Context = store.Context;
const Str = store.Str;
const eq = store.eq;
const help = @embedFile("help.txt");

fn printLine(s: Str) !void {
    try store.write(1, s);
    try store.write(1, "\n");
}

fn register(ctx: *Context, id: Str, path: Str, create: bool) !void {
    try store.validate(id);
    const blueprint = try registerBlueprint(ctx, id, path, create);
    try printLine(try ctx.json(try service.entry(ctx, service.info(ctx), id, blueprint)));
}

fn registerBlueprint(ctx: *Context, id: Str, path: Str, create: bool) !Str {
    const lock = try ctx.acquire("registry.lock");
    defer lock.release();
    var map = try ctx.registry();
    // Only a repeated create for the same ID and directory can reuse an entry.
    var it = map.object.iterator();
    while (it.next()) |entry| {
        if (!std.ascii.eqlIgnoreCase(id, entry.key_ptr.*)) continue;
        if (!create or !eq(id, entry.key_ptr.*)) return error.ProjectAlreadyRegistered;
        const existing = ctx.blueprint(path, false) catch |err| switch (err) {
            error.DirectoryNotFound => return error.ProjectAlreadyRegistered,
            else => return err,
        };
        if (!eq(existing, entry.value_ptr.string)) return error.ProjectAlreadyRegistered;
        try ctx.seedBlueprint(existing);
        try db.apply(ctx, try ctx.paths(id, existing));
        return existing;
    }
    const root = try ctx.join(ctx.home, "data");
    try ctx.directory(root);
    for (try ctx.list(root, true)) |name| {
        const existing = std.mem.trimEnd(u8, name, "/");
        if (!eq(existing, id) and std.ascii.eqlIgnoreCase(id, existing)) return error.ProjectIdCaseMismatch;
    }
    const blueprint = try ctx.blueprint(path, create);
    for (map.object.values()) |registered| {
        if (eq(blueprint, registered.string)) return error.BlueprintAlreadyRegistered;
    }
    if (create) try ctx.seedBlueprint(blueprint);
    const p = try ctx.paths(id, blueprint);
    try ctx.directory(try ctx.join(root, id));
    try ctx.directory(std.fs.path.dirname(p.db).?);
    try ctx.directory(p.files);
    try db.apply(ctx, p);
    try map.object.put(ctx.a, id, .{ .string = blueprint });
    try ctx.save(map);
    return blueprint;
}

fn file(ctx: *Context, args: []const Str) !void {
    if (args.len < 3 or args.len > 4) return error.InvalidArguments;
    const action = args[1];
    const p = try ctx.project(args[2]);
    if (eq(action, "ls")) {
        const path = if (args.len == 4) try ctx.within(p.files, args[3], false) else p.files;
        return printLine(try ctx.json(try ctx.list(path, false)));
    }
    if (args.len != 4) return error.ExpectedFilePath;
    const name = args[3];
    const put = eq(action, "put");
    const path = try ctx.within(p.files, name, put);
    if (eq(action, "get")) return store.write(1, try ctx.read(path));
    if (put) {
        if (c.isatty(0) != 0) return error.PipeFileBytesToStdin;
        var buf: [8192]u8 = undefined;
        var reader = std.Io.File.stdin().readerStreaming(ctx.io, &buf);
        try ctx.atomic(path, try reader.interface.allocRemaining(ctx.a, .unlimited));
    } else if (eq(action, "rm")) {
        if (c.unlink(path) != 0) return error.CannotRemoveFile;
    } else return error.UnknownFileAction;
    if (c.utimensat(c.AT.FDCWD, p.files, null, 0) != 0) return error.UpdateTimeFailed;
    try printLine(try ctx.json(.{ .id = p.id, .path = name, .action = action }));
}

fn run(ctx: *Context, raw: []const [:0]const u8) !void {
    const args = try ctx.a.alloc(Str, raw.len);
    for (raw, 0..) |arg, i| {
        if (eq(arg, "--json")) return error.RemovedJsonFlag;
        args[i] = arg;
    }
    const cmd = if (args.len > 0) args[0] else "--help";
    if (eq(cmd, "-h") or eq(cmd, "--help")) return store.write(1, help);
    if (eq(cmd, "-v") or eq(cmd, "--version")) return printLine(std.mem.sliceTo(help[7..], ' '));
    if (eq(cmd, "up") or eq(cmd, "down") or eq(cmd, "status")) {
        var port: u16 = 7500;
        if (args.len == 3 and eq(cmd, "up") and eq(args[1], "--port")) {
            port = try std.fmt.parseInt(u16, args[2], 10);
        } else if (args.len != 1) return error.InvalidArguments;
        return service.command(ctx, cmd, port);
    }
    if (eq(cmd, "ls") and args.len == 1) {
        const info = service.info(ctx);
        const reg = try ctx.registry();
        var items: std.ArrayList(service.Entry) = .empty;
        var it = reg.object.iterator();
        while (it.next()) |e| try items.append(ctx.a, try service.entry(ctx, info, e.key_ptr.*, e.value_ptr.string));
        return printLine(try ctx.json(items.items));
    }
    if (eq(cmd, "create") or eq(cmd, "register")) {
        if (args.len != 2 and args.len != 3) return error.InvalidArguments;
        return register(ctx, args[1], if (args.len == 3) args[2] else ".", eq(cmd, "create"));
    }
    if (eq(cmd, "unregister") and args.len == 2) {
        const lock = try ctx.acquire("registry.lock");
        defer lock.release();
        var map = try ctx.registry();
        if (!map.object.orderedRemove(args[1])) return error.UnknownProject;
        try ctx.save(map);
        return printLine(try ctx.json(.{ .id = args[1], .removed = true, .dataRetained = true }));
    }
    if (eq(cmd, "sql")) {
        var params: []const store.Value = &.{};
        if (args.len == 5) {
            for (1..4) |i| {
                if (!eq(args[i], "--params")) continue;
                params = try ctx.parse([]const store.Value, args[i + 1]);
                std.mem.copyForwards(Str, args[i..3], args[i + 2 ..]);
                break;
            } else return error.InvalidArguments;
        } else if (args.len != 3) return error.InvalidArguments;
        return printLine(try db.query(ctx, try ctx.project(args[1]), args[2], params, false));
    }
    if (eq(cmd, "file")) return file(ctx, args);
    return error.InvalidArguments;
}
pub fn main(init: std.process.Init) !u8 {
    _ = c.umask(0o077);
    const a = init.arena.allocator();
    const args = try init.minimal.args.toSlice(a);
    const override = init.environ_map.get("BOBBER_HOME") orelse "";
    const root = if (override.len != 0) override else try std.fs.path.join(a, &.{ init.environ_map.get("HOME") orelse return error.MissingHome, ".bobber" });
    const home = if (std.fs.path.isAbsolute(root)) try std.fs.path.resolveAlloc(a, &.{root}) else try std.fs.path.resolveAlloc(a, &.{ try std.process.currentPathAlloc(init.io, a), root });
    var ctx = Context{ .io = init.io, .a = a, .home = home };
    run(&ctx, args[1..]) catch |err| {
        const msg = ctx.detail orelse switch (err) {
            error.RemovedJsonFlag => "Remove --json. Structured results are already JSON.",
            error.InvalidArguments => "Invalid command or arguments. See bobber --help",
            error.StartupFailed => "Startup failed. Check server.log under BOBBER_HOME",
            else => @errorName(err),
        };
        std.debug.print("bobber: {s}\n", .{msg});
        return 1;
    };
    return 0;
}
