const std = @import("std");
const c = std.c;
const store = @import("store.zig");
const web = @import("web.zig");
const Context = store.Context;
const Str = store.Str;
const eq = store.eq;
const Info = struct { pid: c_int, port: u16, secret: Str };
pub const Entry = struct { id: Str, blueprint: Str, url: ?Str };
pub fn entry(ctx: *Context, server: ?Info, id: Str, blueprint: Str) !Entry {
    return .{ .id = id, .blueprint = blueprint, .url = if (server) |s| try ctx.fmt("http://127.0.0.1:{d}/project/{s}", .{ s.port, id }) else null };
}

fn timeout(fd: c_int, seconds: c_long) void {
    const time = c.timeval{ .sec = seconds, .usec = 0 };
    _ = c.setsockopt(fd, c.SOL.SOCKET, c.SO.RCVTIMEO, &time, @sizeOf(c.timeval));
    _ = c.setsockopt(fd, c.SOL.SOCKET, c.SO.SNDTIMEO, &time, @sizeOf(c.timeval));
}
fn request(ctx: *Context, s: Info, stop: bool) !Str {
    const addr = try std.Io.net.IpAddress.parse("127.0.0.1", s.port);
    const stream = try addr.connect(ctx.io, .{ .mode = .stream });
    defer stream.close(ctx.io);
    const fd = stream.socket.handle;
    timeout(fd, 1);
    const extra = if (stop) try ctx.fmt("X-Bobber-Stop: {s}\r\nContent-Length: 0\r\n", .{s.secret}) else "";
    try store.write(fd, try ctx.fmt("{s} HTTP/1.1\r\nHost: 127.0.0.1:{d}\r\nConnection: close\r\n{s}\r\n", .{ if (stop) "POST /stop" else "GET /health", s.port, extra }));
    var buf: [4096]u8 = undefined;
    var n: usize = 0;
    while (n < buf.len) {
        const len = c.read(fd, buf[n..].ptr, buf.len - n);
        if (len < 0) return error.Unavailable;
        if (len == 0) break;
        n += @intCast(len);
    }
    if (!std.mem.startsWith(u8, buf[0..n], "HTTP/1.1 200 ")) return error.Unavailable;
    const parts = std.mem.cut(u8, buf[0..n], "\r\n\r\n") orelse return error.Unavailable;
    return ctx.a.dupe(u8, parts.@"1");
}

pub fn info(ctx: *Context) ?Info {
    const path = ctx.join(ctx.home, "server.json") catch return null;
    const data = ctx.read(path) catch return null;
    const s = ctx.parse(Info, data) catch return null;
    if (s.pid <= 0 or s.port == 0 or c.kill(s.pid, @fromBackingInt(@intCast(0))) != 0) return null;
    const body = request(ctx, s, false) catch return null;
    const health = ctx.parse(struct { pid: c_int, service: Str }, body) catch return null;
    return if (health.pid == s.pid and eq(health.service, "bobber")) s else null;
}

extern fn usleep(usec: c_uint) c_int;
fn detach(ctx: *Context, port: u16) !void {
    try ctx.directory(ctx.home);
    const path = try ctx.join(ctx.home, "server.log");
    const log = c.open(path, .{ .ACCMODE = .WRONLY, .CREAT = true, .APPEND = true, .NOFOLLOW = true }, @as(c_int, 0o600));
    if (log < 0) return error.OpenLog;
    defer _ = c.close(log);
    const home = try ctx.z(ctx.home);
    const pid = c.fork();
    if (pid < 0) return error.ForkFailed;
    if (pid > 0) return;
    if (c.setsid() < 0 or c.chdir(home) != 0) std.process.exit(1);
    const devnull = c.open("/dev/null", .{});
    if (devnull < 0 or c.dup2(devnull, 0) < 0 or c.dup2(log, 1) < 0 or c.dup2(log, 2) < 0) std.process.exit(1);
    if (devnull > 2) _ = c.close(devnull);
    if (log > 2) _ = c.close(log);
    serve(ctx, port) catch |err| {
        std.debug.print("bobber: {s}\n", .{@errorName(err)});
        std.process.exit(1);
    };
    std.process.exit(0);
}
pub fn command(ctx: *Context, cmd: Str, port: u16) !void {
    var server = info(ctx);
    if (eq(cmd, "up") and server == null) {
        try detach(ctx, port);
        for (0..100) |_| {
            _ = usleep(50000);
            server = info(ctx);
            if (server != null) break;
        }
        if (server == null) return error.StartupFailed;
    } else if (eq(cmd, "down") and server != null) {
        _ = try request(ctx, server.?, true);
        const path = try ctx.join(ctx.home, "server.json");
        for (0..100) |_| {
            if (try ctx.stat(path) == null) break;
            _ = usleep(50000);
        } else return error.ServerStillRunning;
        server = null;
    }
    const result = if (server) |s| try ctx.json(.{ .running = true, .pid = s.pid, .port = s.port, .url = try ctx.fmt("http://127.0.0.1:{d}/", .{s.port}) }) else try ctx.json(.{ .running = false });
    try store.write(1, result);
    try store.write(1, "\n");
}

var stopping = std.atomic.Value(bool).init(false);
var active = std.atomic.Value(usize).init(0);
fn onSignal(_: std.posix.SIG) callconv(.c) void {
    stopping.store(true, .release);
}
fn connection(parent: Context, stream: std.Io.net.Stream, s: Info) void {
    defer _ = active.fetchSub(1, .release);
    defer stream.close(parent.io);
    timeout(stream.socket.handle, 10);
    var arena = std.heap.ArenaAllocator.init(std.heap.page_allocator);
    defer arena.deinit();
    var ctx = Context{ .io = parent.io, .home = parent.home, .a = arena.allocator() };
    var in: [16384]u8 = undefined;
    var out: [8192]u8 = undefined;
    var r = stream.reader(ctx.io, &in);
    var w = stream.writer(ctx.io, &out);
    var server = std.http.Server.init(&r.interface, &w.interface);
    var req = server.receiveHead() catch return;
    web.respond(&ctx, &req, s.port, s.secret, &stopping) catch return;
}
fn serve(ctx: *Context, port: u16) !void {
    const lock = try ctx.acquire("server.lock");
    defer lock.release();
    const handler: std.posix.Sigaction = .{ .handler = .{ .handler = onSignal }, .mask = std.posix.sigemptyset(), .flags = 0 };
    std.posix.sigaction(.TERM, &handler, null);
    std.posix.sigaction(.INT, &handler, null);
    const address = try std.Io.net.IpAddress.parse("127.0.0.1", port);
    var listener = try address.listen(ctx.io, .{ .reuse_address = true });
    defer listener.deinit(ctx.io);
    var key: [32]u8 = undefined;
    try ctx.io.randomSecure(&key);
    const secret = std.fmt.bytesToHex(key, .lower);
    const s = Info{ .port = listener.socket.address.getPort(), .pid = c.getpid(), .secret = &secret };
    const path = try ctx.join(ctx.home, "server.json");
    try ctx.atomic(path, try ctx.json(s));
    defer _ = c.unlink(path);
    var polls = [_]c.pollfd{.{ .fd = listener.socket.handle, .events = c.POLL.IN, .revents = 0 }};
    while (!stopping.load(.acquire)) {
        if (c.poll(&polls, 1, 250) <= 0) continue;
        const stream = listener.accept(ctx.io) catch continue;
        if (active.load(.acquire) >= 64) {
            stream.close(ctx.io);
            continue;
        }
        _ = active.fetchAdd(1, .acquire);
        const thread = std.Thread.spawn(.{}, connection, .{ ctx.*, stream, s }) catch {
            _ = active.fetchSub(1, .release);
            stream.close(ctx.io);
            continue;
        };
        thread.detach();
    }
    for (0..100) |_| {
        if (active.load(.acquire) == 0) break;
        _ = usleep(10000);
    }
}
