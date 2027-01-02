const std = @import("std");
const store = @import("store.zig");
const Str = store.Str;
const Value = store.Value;
const Context = store.Context;
const Project = store.Project;

const Db = opaque {};
const Stmt = opaque {};
extern fn sqlite3_open_v2([*:0]const u8, *?*Db, c_int, ?[*:0]const u8) c_int;
extern fn sqlite3_close(*Db) c_int;
extern fn sqlite3_errmsg(*Db) [*:0]const u8;
extern fn sqlite3_exec(*Db, [*:0]const u8, ?*const anyopaque, ?*anyopaque, ?*anyopaque) c_int;
extern fn sqlite3_prepare_v2(*Db, [*]const u8, c_int, *?*Stmt, *[*]const u8) c_int;
extern fn sqlite3_step(*Stmt) c_int;
extern fn sqlite3_finalize(*Stmt) c_int;
extern fn sqlite3_stmt_readonly(*Stmt) c_int;
extern fn sqlite3_bind_parameter_count(*Stmt) c_int;
extern fn sqlite3_bind_int64(*Stmt, c_int, i64) c_int;
extern fn sqlite3_bind_double(*Stmt, c_int, f64) c_int;
extern fn sqlite3_bind_text(*Stmt, c_int, [*]const u8, c_int, ?*const anyopaque) c_int;
extern fn sqlite3_bind_null(*Stmt, c_int) c_int;
extern fn sqlite3_column_count(*Stmt) c_int;
extern fn sqlite3_column_type(*Stmt, c_int) c_int;
extern fn sqlite3_column_text(*Stmt, c_int) ?[*]const u8;
extern fn sqlite3_column_blob(*Stmt, c_int) ?[*]const u8;
extern fn sqlite3_column_bytes(*Stmt, c_int) c_int;
extern fn sqlite3_column_int64(*Stmt, c_int) i64;
extern fn sqlite3_column_double(*Stmt, c_int) f64;
extern fn sqlite3_column_name(*Stmt, c_int) [*:0]const u8;
extern fn sqlite3_changes(*Db) c_int;
extern fn sqlite3_last_insert_rowid(*Db) i64;

fn fail(ctx: *Context, db: *Db) error{SQLite} {
    ctx.detail = ctx.a.dupe(u8, std.mem.span(sqlite3_errmsg(db))) catch null;
    return error.SQLite;
}
fn open(ctx: *Context, p: Project, readonly: bool) !*Db {
    if (try ctx.stat(p.db)) |s| if (s.kind != .file or s.nlink != 1) return error.UnsafeDatabase;
    var handle: ?*Db = null;
    const flags: c_int = if (readonly) 1 else 2 | 4; // READONLY or READWRITE | CREATE
    const rc = sqlite3_open_v2(p.db, &handle, flags | 0x01000000, null); // NOFOLLOW
    const db = handle orelse return error.OpenFailed;
    errdefer _ = sqlite3_close(db);
    if (rc != 0 or sqlite3_exec(db, "PRAGMA busy_timeout=5000;PRAGMA trusted_schema=OFF;", null, null, null) != 0) return fail(ctx, db);
    if (readonly and sqlite3_exec(db, "PRAGMA query_only=ON;", null, null, null) != 0) return fail(ctx, db);
    return db;
}

// SQLite finds the actual end of a statement, including quoted semicolons.
// Only leading keywords are parsed here, before SQLite can run any PRAGMA.
fn skip(input: Str) Str {
    var s = std.mem.trimStart(u8, input, " \t\r\n\x0c");
    while (s.len > 0) {
        if (std.mem.cutPrefix(u8, s, "--")) |line| {
            s = (std.mem.cutScalar(u8, line, '\n') orelse return "").@"1";
        } else if (std.mem.cutPrefix(u8, s, "/*")) |block| {
            s = (std.mem.cut(u8, block, "*/") orelse return "").@"1";
        } else break;
        s = std.mem.trimStart(u8, s, " \t\r\n\x0c");
    }
    return s;
}
fn next(input: Str) Str {
    var s = skip(input);
    while (std.mem.cutPrefix(u8, s, ";")) |tail| s = skip(tail);
    return s;
}
fn take(s: *Str, word: Str) bool {
    const tail = skip(s.*);
    if (!std.ascii.startsWithIgnoreCase(tail, word)) return false;
    const rest = tail[word.len..];
    if (rest.len > 0 and (std.ascii.isAlphanumeric(rest[0]) or rest[0] == '_')) return false;
    s.* = rest;
    return true;
}
fn schema(input: Str) bool {
    var s = input;
    if (!take(&s, "CREATE")) return false;
    if (!take(&s, "TABLE")) {
        _ = take(&s, "UNIQUE");
        if (!take(&s, "INDEX")) return false;
    }
    return take(&s, "IF") and take(&s, "NOT") and take(&s, "EXISTS");
}
fn prepare(ctx: *Context, db: *Db, s: *Str) !*Stmt {
    if (s.len == 0 or s.len > std.math.maxInt(c_int) or std.mem.findScalar(u8, s.*, 0) != null) return error.InvalidStatement;
    var stmt: ?*Stmt = null;
    var end: [*]const u8 = undefined;
    if (sqlite3_prepare_v2(db, s.ptr, @intCast(s.len), &stmt, &end) != 0) return fail(ctx, db);
    s.* = next(s.*[@intFromPtr(end) - @intFromPtr(s.ptr) ..]);
    return stmt orelse error.EmptyStatement;
}
pub fn apply(ctx: *Context, p: Project) !void {
    const db = try open(ctx, p, false);
    defer _ = sqlite3_close(db);
    if (try ctx.stat(p.tables) == null) return;
    const names = try ctx.list(p.tables, true);
    if (sqlite3_exec(db, "BEGIN", null, null, null) != 0) return fail(ctx, db);
    errdefer _ = sqlite3_exec(db, "ROLLBACK", null, null, null);
    for (names) |name| {
        if (!std.mem.endsWith(u8, name, ".sql")) continue;
        errdefer ctx.detail = ctx.fmt("tables/{s}: {s}", .{ name, ctx.detail orelse "expected CREATE TABLE/INDEX IF NOT EXISTS" }) catch null;
        var s = next(try ctx.read(try ctx.within(p.tables, name, false)));
        while (s.len > 0) {
            if (!schema(s)) return error.InvalidSchema;
            const stmt = try prepare(ctx, db, &s);
            defer _ = sqlite3_finalize(stmt);
            if (sqlite3_step(stmt) != 101) return fail(ctx, db);
        }
    }
    if (sqlite3_exec(db, "COMMIT", null, null, null) != 0) return fail(ctx, db);
}
fn column(ctx: *Context, stmt: *Stmt, i: c_int) !Value {
    return switch (sqlite3_column_type(stmt, i)) {
        1 => .{ .integer = sqlite3_column_int64(stmt, i) },
        2 => blk: {
            const f = sqlite3_column_double(stmt, i);
            break :blk if (std.math.isFinite(f)) .{ .float = f } else .null;
        },
        3 => blk: {
            const ptr = sqlite3_column_text(stmt, i) orelse return error.OutOfMemory;
            const txt = ptr[0..@intCast(sqlite3_column_bytes(stmt, i))];
            if (!std.unicode.utf8ValidateSlice(txt)) return error.InvalidUtf8;
            break :blk .{ .string = try ctx.a.dupe(u8, txt) };
        },
        4 => blk: {
            var obj: Value = .{ .object = .empty };
            if (sqlite3_column_blob(stmt, i)) |bytes| {
                for (bytes[0..@intCast(sqlite3_column_bytes(stmt, i))], 0..) |byte, j| {
                    try obj.object.put(ctx.a, try ctx.fmt("{d}", .{j}), .{ .integer = byte });
                }
            }
            break :blk obj;
        },
        else => .null,
    };
}
pub fn query(ctx: *Context, p: Project, input: Str, params: []const Value, readonly: bool) !Str {
    var s = next(input);
    var test_word = s;
    if (!take(&test_word, "SELECT") and !take(&test_word, "WITH") and !take(&test_word, "VALUES") and !take(&test_word, "EXPLAIN")) {
        if (readonly) return error.ReadOnlyView;
        if (!take(&test_word, "INSERT") and !take(&test_word, "UPDATE") and !take(&test_word, "REPLACE") and !take(&test_word, "DELETE") and !take(&test_word, "CREATE") and !take(&test_word, "ALTER") and !take(&test_word, "DROP")) return error.UnsupportedSql;
    }
    try apply(ctx, p);
    const db = try open(ctx, p, readonly);
    defer _ = sqlite3_close(db);
    const stmt = try prepare(ctx, db, &s);
    defer _ = sqlite3_finalize(stmt);
    if (s.len != 0) return error.ExpectedOneStatement;
    if (readonly and sqlite3_stmt_readonly(stmt) == 0) return error.ReadOnlyView;
    if (sqlite3_bind_parameter_count(stmt) != params.len) return error.ParameterCountMismatch;
    for (params, 1..) |param, pos| {
        const i: c_int = @intCast(pos);
        const rc = switch (param) {
            .null => sqlite3_bind_null(stmt, i),
            .integer => |n| sqlite3_bind_int64(stmt, i, n),
            .bool => |b| sqlite3_bind_int64(stmt, i, @intFromBool(b)),
            .float => |f| sqlite3_bind_double(stmt, i, f),
            .string => |str| sqlite3_bind_text(stmt, i, str.ptr, @intCast(str.len), null),
            else => return error.InvalidParameter,
        };
        if (rc != 0) return fail(ctx, db);
    }
    const count = sqlite3_column_count(stmt);
    var rows = std.json.Array.init(ctx.a);
    while (true) {
        switch (sqlite3_step(stmt)) {
            101 => break,
            100 => {},
            else => return fail(ctx, db),
        }
        var row: Value = .{ .object = .empty };
        var i: c_int = 0;
        while (i < count) : (i += 1) {
            const name = try ctx.a.dupe(u8, std.mem.span(sqlite3_column_name(stmt, i)));
            try row.object.put(ctx.a, name, try column(ctx, stmt, i));
        }
        try rows.append(row);
    }
    if (count > 0) return ctx.json(.{ .rows = rows.items });
    return ctx.json(.{ .changes = sqlite3_changes(db), .lastInsertRowid = sqlite3_last_insert_rowid(db) });
}
