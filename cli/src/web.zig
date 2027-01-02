const std = @import("std");
const store = @import("store.zig");
const Str = store.Str;
const Context = store.Context;
const Project = store.Project;
const eq = store.eq;
const sql = @import("sql.zig");
const Request = std.http.Server.Request;
const Header = std.http.Header;
const Status = std.http.Status;
const html_type = "text/html; charset=utf-8";
const dashboard_csp = "default-src 'self'; script-src 'sha256-" ++ @embedFile("csp") ++ "'; img-src data:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";
const view_csp = "sandbox allow-scripts; default-src 'self'; connect-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-src 'none'";
const file_csp = "sandbox; default-src 'none'";

const Response = struct {
    body: Str,
    status: Status = .ok,
    mime: Str = "application/json; charset=utf-8",
    csp: ?Str = null,
    cors: bool = false,
    encoding: ?Str = null,
    attachment: bool = false,
    fn send(res: Response, req: *Request) !void {
        var headers: [8]Header = undefined;
        var count: usize = 0;
        for ([_]Header{
            .{ .name = "Content-Type", .value = res.mime },
            .{ .name = "Cache-Control", .value = "no-store" },
            .{ .name = "X-Content-Type-Options", .value = "nosniff" },
            .{ .name = "Content-Security-Policy", .value = res.csp orelse "" },
            .{ .name = "Access-Control-Allow-Origin", .value = if (res.cors) "null" else "" },
            .{ .name = "Content-Encoding", .value = res.encoding orelse "" },
            .{ .name = "Vary", .value = if (res.csp != null and eq(res.csp.?, dashboard_csp)) "Accept-Encoding" else "" },
            .{ .name = "Content-Disposition", .value = if (res.attachment) "attachment" else "" },
        }) |h| {
            if (h.value.len == 0) continue;
            headers[count] = h;
            count += 1;
        }
        try req.respond(res.body, .{ .status = res.status, .keep_alive = false, .extra_headers = headers[0..count] });
    }
};
fn failure(ctx: *Context, status: Status, msg: Str) !Response {
    return .{ .status = status, .body = try ctx.json(.{ .@"error" = msg }) };
}
fn header(req: *Request, name: Str) ?Str {
    var it = req.iterateHeaders();
    while (it.next()) |h| if (std.ascii.eqlIgnoreCase(h.name, name)) return h.value;
    return null;
}
fn dashboard(req: *Request) Response {
    var res = Response{ .body = @embedFile("home"), .mime = html_type, .csp = dashboard_csp };
    var values = std.mem.tokenizeAny(u8, header(req, "accept-encoding") orelse "", ", \t");
    while (values.next()) |e| {
        if (std.ascii.eqlIgnoreCase(e, "br")) {
            res.body = @embedFile("home.br");
            res.encoding = "br";
            break;
        }
        if (std.ascii.eqlIgnoreCase(e, "gzip")) {
            res.body = @embedFile("home.gz");
            res.encoding = "gzip";
        }
    }
    return res;
}
fn mimeType(path: Str) Str {
    const ext = std.fs.path.extension(path);
    const types = [_][2]Str{
        .{ ".htm", html_type },           .{ ".html", html_type },          .{ ".css", "text/css" },      .{ ".js", "text/javascript" }, .{ ".mjs", "text/javascript" },
        .{ ".json", "application/json" }, .{ ".wasm", "application/wasm" }, .{ ".txt", "text/plain" },    .{ ".md", "text/markdown" },   .{ ".csv", "text/csv" },
        .{ ".pdf", "application/pdf" },   .{ ".xml", "application/xml" },   .{ ".png", "image/png" },     .{ ".gif", "image/gif" },      .{ ".webp", "image/webp" },
        .{ ".jpeg", "image/jpeg" },       .{ ".jpg", "image/jpeg" },        .{ ".svg", "image/svg+xml" }, .{ ".ico", "image/x-icon" },   .{ ".avif", "image/avif" },
        .{ ".woff", "font/woff" },        .{ ".woff2", "font/woff2" },      .{ ".ttf", "font/ttf" },      .{ ".otf", "font/otf" },       .{ ".mp4", "video/mp4" },
        .{ ".webm", "video/webm" },       .{ ".wav", "audio/wav" },         .{ ".mp3", "audio/mpeg" },    .{ ".ogg", "audio/ogg" },      .{ ".zip", "application/zip" },
        .{ ".gz", "application/gzip" },
    };
    for (types) |kv| if (std.ascii.eqlIgnoreCase(ext, kv[0])) return kv[1];
    return "application/octet-stream";
}
fn view(ctx: *Context, p: Project, name: Str, key: Str) !Response {
    const entry = if (name.len != 0) name else "index.html";
    const mime = mimeType(entry);
    var source: Str = undefined;
    if (eq(entry, "index.html") and try ctx.stat(try ctx.join(p.views, entry)) == null) {
        source = @embedFile("browser/starter.html");
    } else {
        source = try ctx.read(try ctx.within(p.views, entry, false));
    }
    if (!eq(mime, html_type)) return .{ .body = source, .mime = mime, .csp = view_csp, .cors = true };
    try sql.apply(ctx, p);
    const client = try std.mem.replaceOwned(u8, ctx.a, @embedFile("browser/client.js"), "__PROJECT__", p.id);
    const script = try std.mem.replaceOwned(u8, ctx.a, client, "__KEY__", key);
    var pos: usize = 0;
    if (std.ascii.startsWithIgnoreCase(std.mem.trimStart(u8, source, " \r\n\t"), "<!doctype")) {
        if (std.mem.findScalar(u8, source, '>')) |i| pos = i + 1;
    }
    const page = try ctx.fmt("{s}<script>{s}</script>{s}", .{ source[0..pos], script, source[pos..] });
    return .{ .body = page, .mime = html_type, .csp = view_csp };
}
fn stamp(ctx: *Context, path: Str) !Str {
    const meta = try ctx.stat(path) orelse return "";
    return ctx.fmt("{d}:{d}", .{ meta.mtime.nanoseconds, meta.size });
}
fn data(ctx: *Context, p: Project, req: *Request, path: Str, key: Str) !Response {
    const token, const action = std.mem.cutScalar(u8, path, '/') orelse return error.Forbidden;
    if (!eq(token, key)) return error.Forbidden;
    if (req.head.method == .POST and eq(action, "query")) {
        const limit = 1024 * 1024;
        if ((req.head.content_length orelse 0) > limit) return error.StreamTooLong;
        var buf: [4096]u8 = undefined;
        const input = try req.readerExpectContinue(&buf);
        const body = try input.allocRemaining(ctx.a, .limited(limit + 1));
        if (body.len > limit) return error.StreamTooLong;
        const query = try ctx.parse(struct { statement: Str, params: []const store.Value = &.{} }, body);
        return .{ .body = try sql.query(ctx, p, query.statement, query.params, true) };
    }
    if (req.head.method == .GET and eq(action, "version")) {
        const v = try ctx.fmt("{s}/{s}/{s}", .{ try stamp(ctx, p.db), try stamp(ctx, try ctx.fmt("{s}-wal", .{p.db})), try stamp(ctx, p.files) });
        return .{ .body = try ctx.json(.{ .version = v }) };
    }
    if (req.head.method == .GET) {
        if (std.mem.cutPrefix(u8, action, "files/")) |name| {
            const file = try ctx.within(p.files, name, false);
            const mime = mimeType(file);
            return .{ .body = try ctx.read(file), .mime = mime, .csp = file_csp, .attachment = eq(mime, html_type) or eq(mime, "text/javascript") };
        }
    }
    return error.NotFound;
}
fn split(s: Str) struct { Str, Str } {
    if (std.mem.cutScalar(u8, s, '/')) |parts| return .{ parts.@"0", parts.@"1" };
    return .{ s, "" };
}
fn route(ctx: *Context, req: *Request, port: u16, secret: Str, stopping: *std.atomic.Value(bool), cors: *bool) !Response {
    const host = header(req, "host") orelse return error.Forbidden;
    if (!eq(host, try ctx.fmt("127.0.0.1:{d}", .{port})) and !eq(host, try ctx.fmt("localhost:{d}", .{port}))) return error.Forbidden;
    const target = std.mem.cutPrefix(u8, req.head.target, "/") orelse return error.BadRequest;
    const path = std.Uri.percentDecodeInPlace(try ctx.a.dupe(u8, std.mem.sliceTo(target, '?')));
    if (std.mem.findScalar(u8, path, 0) != null or !std.unicode.utf8ValidateSlice(path)) return error.BadRequest;
    const area, const rest = split(path);
    const id, const name = split(rest);
    const get = req.head.method == .GET;
    if (get and eq(path, "health")) return .{ .body = try ctx.json(.{ .service = "bobber", .pid = std.c.getpid() }) };
    if (req.head.method == .POST and eq(path, "stop") and eq(header(req, "x-bobber-stop") orelse "", secret)) {
        stopping.store(true, .release);
        return .{ .body = "{\"stopping\":true}" };
    }
    if (eq(area, "manage")) {
        if (!eq(header(req, "x-bobber") orelse "", "manage")) return error.Forbidden;
        if (header(req, "origin")) |origin| if (!eq(origin, try ctx.fmt("http://{s}", .{host}))) return error.Forbidden;
        if (!get or rest.len != 0) return error.NotFound;
        const reg = try ctx.registry();
        var entries: std.ArrayList(struct { id: Str, blueprint: Str }) = .empty;
        var it = reg.object.iterator();
        while (it.next()) |e| try entries.append(ctx.a, .{ .id = e.key_ptr.*, .blueprint = e.value_ptr.string });
        return .{ .body = try ctx.json(.{ .projects = entries.items }) };
    }
    if (get and (path.len == 0 or eq(area, "project"))) {
        if (id.len != 0) _ = try ctx.project(id);
        return dashboard(req);
    }
    if (eq(area, "data") or (eq(area, "view") and get)) {
        const project = try ctx.project(id);
        var digest: [32]u8 = undefined;
        std.crypto.auth.hmac.sha2.HmacSha256.create(&digest, id, secret);
        const key = std.fmt.bytesToHex(digest, .lower);
        if (eq(area, "view")) return view(ctx, project, name, &key);
        cors.* = true;
        return data(ctx, project, req, name, &key);
    }
    return error.NotFound;
}
pub fn respond(ctx: *Context, req: *Request, port: u16, secret: Str, stopping: *std.atomic.Value(bool)) !void {
    var cors = false;
    var res = route(ctx, req, port, secret, stopping, &cors) catch |err| try failure(ctx, switch (err) {
        error.Forbidden => .forbidden,
        error.NotFound, error.FileNotFound, error.DirectoryNotFound => .not_found,
        error.StreamTooLong => .payload_too_large,
        else => .bad_request,
    }, ctx.detail orelse @errorName(err));
    res.cors = res.cors or cors;
    try res.send(req);
}
