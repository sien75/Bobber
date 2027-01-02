const std = @import("std");
const c = std.c;
const Dir = std.Io.Dir;
pub const Str = []const u8;
pub const Z = [:0]const u8;
pub fn eq(a: Str, b: Str) bool {
    return std.mem.eql(u8, a, b);
}
pub const Value = std.json.Value;

pub const Context = struct {
    a: std.mem.Allocator,
    io: std.Io,
    home: Str,
    detail: ?Str = null,

    pub fn fmt(self: Context, comptime format: Str, args: anytype) !Z {
        return self.a.printSentinel(format, args, 0);
    }
    pub fn z(self: Context, path: Str) !Z {
        if (std.mem.findScalar(u8, path, 0) != null) return error.InvalidPath;
        return self.a.dupeSentinel(u8, path, 0);
    }
    pub fn join(self: Context, root: Str, path: Str) !Z {
        return self.fmt("{s}/{s}", .{ std.mem.trimEnd(u8, root, "/"), path });
    }
    pub fn json(self: Context, data: anytype) !Str {
        return std.json.Stringify.valueAlloc(self.a, data, .{ .whitespace = .indent_2 });
    }
    pub fn parse(self: Context, comptime T: type, bytes: Str) !T {
        return std.json.parseFromSliceLeaky(T, self.a, bytes, .{ .allocate = .alloc_always, .ignore_unknown_fields = true });
    }
    pub fn stat(self: Context, path: Str) !?Dir.Stat {
        return Dir.cwd().statFile(self.io, path, .{ .follow_symlinks = false }) catch |err| switch (err) {
            error.FileNotFound => null,
            else => return err,
        };
    }
    pub fn directory(self: Context, path: Str) !void {
        try Dir.cwd().createDirPath(self.io, path);
        try self.requireDir(path);
    }
    pub fn requireDir(self: Context, path: Str) !void {
        const s = try self.stat(path) orelse return error.DirectoryNotFound;
        if (s.kind != .directory) return error.ExpectedDirectory;
    }
    pub fn read(self: Context, path: Str) !Str {
        const s = try self.stat(path) orelse return error.FileNotFound;
        if (s.kind != .file or s.nlink > 1) return error.ExpectedRegularFile;
        return Dir.cwd().readFileAlloc(self.io, path, self.a, .unlimited);
    }
    pub fn atomic(self: Context, path: Z, bytes: Str) !void {
        var random: [12]u8 = undefined;
        self.io.random(&random);
        const tmp = try self.fmt("{s}.{s}.tmp", .{ path, std.fmt.bytesToHex(random, .lower) });
        const file = try Dir.cwd().createFile(self.io, tmp, .{ .exclusive = true });
        defer file.close(self.io);
        errdefer _ = c.unlink(tmp);
        try file.writeStreamingAll(self.io, bytes);
        try file.sync(self.io);
        if (c.rename(tmp, path) != 0) return error.RenameFailed;
    }
    fn seed(self: Context, path: Str, bytes: Str) !void {
        if (try self.stat(path)) |s| {
            if (s.kind != .file) return error.ExpectedRegularFile;
            return;
        }
        const f = try Dir.cwd().createFile(self.io, path, .{ .exclusive = true });
        defer f.close(self.io);
        try f.writeStreamingAll(self.io, bytes);
    }
    pub fn list(self: Context, path: Str, all: bool) ![]const Str {
        try self.requireDir(path);
        var dir = try Dir.cwd().openDir(self.io, path, .{ .iterate = true, .follow_symlinks = false });
        defer dir.close(self.io);
        var it = dir.iterate();
        var names: std.ArrayList(Str) = .empty;
        while (try it.next(self.io)) |entry| {
            if (!all and entry.name[0] == '.') continue;
            const name = switch (entry.kind) {
                .file => try self.a.dupe(u8, entry.name),
                .directory => try self.fmt("{s}/", .{entry.name}),
                else => if (all) try self.a.dupe(u8, entry.name) else continue,
            };
            try names.append(self.a, name);
        }
        std.mem.sort(Str, names.items, {}, struct {
            fn less(_: void, a: Str, b: Str) bool {
                return std.mem.lessThan(u8, a, b);
            }
        }.less);
        return names.items;
    }
    pub fn within(self: Context, root: Str, name: Str, create: bool) !Z {
        if (std.mem.findAny(u8, name, "\\\x00") != null) return error.InvalidRelativePath;
        var parts = std.mem.splitScalar(u8, name, '/');
        var current = try self.z(root);
        while (parts.next()) |part| {
            if (part.len == 0 or part[0] == '.') return error.InvalidRelativePath;
            if (create) try self.directory(current) else try self.requireDir(current);
            current = try self.join(current, part);
        }
        if (try self.stat(current)) |s| {
            if (s.kind == .sym_link or (s.kind == .file and s.nlink > 1)) return error.LinksNotAllowed;
        }
        return current;
    }

    fn checkRoot(self: Context, path: Str) !void {
        const root = if (try self.stat(self.home) != null) try Dir.cwd().realPathFileAlloc(self.io, self.home, self.a) else self.home;
        if (eq(root, path) or std.mem.startsWith(u8, path, try self.join(root, ""))) return error.BlueprintInsideBobberHome;
    }
    pub fn blueprint(self: Context, path: Str, create: bool) !Str {
        const cwd = try std.process.currentPathAlloc(self.io, self.a);
        const target = try std.fs.path.resolveAlloc(self.a, &.{ cwd, path });
        try self.checkRoot(target);
        if (create) try self.directory(target) else try self.requireDir(target);
        const real = try Dir.cwd().realPathFileAlloc(self.io, target, self.a);
        try self.checkRoot(real);
        return real;
    }
    pub fn seedBlueprint(self: Context, real: Str) !void {
        try self.directory(try self.join(real, "tables"));
        try self.directory(try self.join(real, "views"));
        try self.seed(try self.join(real, "tables/schema.sql"), "-- CREATE TABLE IF NOT EXISTS ...\n");
        try self.seed(try self.join(real, "views/index.html"), @embedFile("browser/starter.html"));
        try self.seed(try self.join(real, "AGENTS.md"), @embedFile("agents-template.md"));
    }
    pub fn registry(self: Context) !Value {
        const path = try self.join(self.home, "projects.json");
        if (try self.stat(path) == null) return .{ .object = .empty };
        const v = try self.parse(Value, try self.read(path));
        if (v != .object) return error.InvalidRegistry;
        var it = v.object.iterator();
        while (it.next()) |entry| {
            try validate(entry.key_ptr.*);
            if (entry.value_ptr.* != .string or !std.fs.path.isAbsolute(entry.value_ptr.string)) return error.InvalidRegistry;
        }
        return v;
    }
    pub fn save(self: Context, map: Value) !void {
        try self.atomic(try self.join(self.home, "projects.json"), try self.fmt("{s}\n", .{try self.json(map)}));
    }
    pub fn paths(self: Context, id: Str, bp: Str) !Project {
        try validate(id);
        // NOFOLLOW also rejects platform aliases such as /var on macOS.
        // Resolve the user-selected root only. Links below it stay forbidden.
        const home = try Dir.cwd().realPathFileAlloc(self.io, self.home, self.a);
        const base = try self.fmt("{s}/data/{s}", .{ home, id });
        return .{ .id = id, .blueprint = bp, .db = try self.join(base, "sql/data.sqlite"), .files = try self.join(base, "files"), .views = try self.join(bp, "views"), .tables = try self.join(bp, "tables") };
    }
    pub fn project(self: Context, id: Str) !Project {
        const map = try self.registry();
        const bp = map.object.get(id) orelse return error.UnknownProject;
        return self.paths(id, bp.string);
    }
    pub fn acquire(self: Context, name: Str) !Lock {
        try self.directory(self.home);
        const path = try self.join(self.home, name);
        const fd = c.open(path, .{ .ACCMODE = .RDWR, .CREAT = true, .NOFOLLOW = true }, @as(c_int, 0o600));
        if (fd < 0) return error.LockOpenFailed;
        errdefer _ = c.close(fd);
        if (c.flock(fd, c.LOCK.EX | c.LOCK.NB) != 0) return error.AlreadyRunning;
        if (c.ftruncate(fd, 0) != 0) return error.LockWriteFailed;
        try write(fd, try self.fmt("{d}", .{c.getpid()}));
        return .{ .path = path, .fd = fd };
    }
};
pub const Project = struct { id: Str, blueprint: Str, db: Z, files: Z, views: Z, tables: Z };
pub const Lock = struct {
    path: Z,
    fd: c_int,
    pub fn release(self: Lock) void {
        _ = c.unlink(self.path);
        _ = c.close(self.fd);
    }
};
pub fn validate(id: Str) !void {
    if (id.len == 0 or id.len > 80 or !std.ascii.isAlphanumeric(id[0])) return error.InvalidProjectId;
    for (id) |ch| if (!std.ascii.isAlphanumeric(ch) and ch != '-' and ch != '_') return error.InvalidProjectId;
}
pub fn write(fd: c_int, bytes: Str) !void {
    var rest = bytes;
    while (rest.len > 0) {
        const n = c.write(fd, rest.ptr, rest.len);
        if (n <= 0) return error.WriteFailed;
        rest = rest[@intCast(n)..];
    }
}
