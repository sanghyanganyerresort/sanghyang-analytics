import com.progress.open4gl.Parameter;
import com.progress.open4gl.ProResultSetMetaData;
import com.progress.open4gl.ProResultSetMetaDataImpl;
import com.progress.open4gl.Rowid;
import com.progress.open4gl.javaproxy.Connection;
import com.progress.open4gl.javaproxy.OpenAppObject;
import com.progress.open4gl.javaproxy.ParamArray;
import com.progress.open4gl.javaproxy.ParamArrayMode;

import java.io.BufferedReader;
import java.io.File;
import java.io.InputStreamReader;
import java.lang.reflect.Array;
import java.lang.reflect.InvocationHandler;
import java.lang.reflect.Method;
import java.lang.reflect.Proxy;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.sql.ResultSet;
import java.sql.ResultSetMetaData;
import java.text.SimpleDateFormat;
import java.time.LocalDateTime;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Base64;
import java.util.Collections;
import java.util.GregorianCalendar;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TimeZone;

/**
 * Jembatan Progress OpenEdge 10.2B TERISOLASI khusus modul F&B Recipe (Slot 53 VHP Cloud).
 *
 * Pengaman keras:
 * - Hanya mengizinkan allowlist kecil prosedur baca-verifikasi + tulis F&B Recipe (h-rezept / h-rezlin).
 * - Seluruh prosedur di luar F&B Recipe (Restaurant Article Setup Slot 65, Stocks Admin Slot 24,
 *   Adjust Inventory, GL, bediener, hapus resep utuh) ditolak keras (FORBIDDEN_PROCEDURE, exit 3).
 * - Prosedur tulis resep WAJIB menyertakan `recipe_write_confirmed: true` pada stdin JSON.
 * - `INPUT TEMP-TABLE` hanya diizinkan pada `mk-rezept-create-new-recipe*.p` untuk tabel `s-rezlin`.
 */
public final class OpenEdgeRecipeWriteBridge {

    private static final Set<String> RECIPE_READ_PROCEDURES = Collections.unmodifiableSet(
        new HashSet<>(Arrays.asList(
            "read-bedienerlistbl.p",
            "read-todaybl.p",
            "read-l-artikelbl.p",
            "dump-h-rezeptbl.p",
            "dump-h-rezlinbl.p",
            "prepare-recipe-listbl.p",
            "prepare-ins-rezeptbl.p",
            "prepare-mk-rezeptbl.p",
            "mk-rezept-btn-newbl.p",
            "mk-rezept-create-rezlinbl.p"
        ))
    );

    private static final Set<String> RECIPE_WRITE_PROCEDURES = Collections.unmodifiableSet(
        new HashSet<>(Arrays.asList(
            "prepare-chg-rezeiptbl.p",
            "prepare-chg-rezeipt_1bl.p",
            "check-timebl.p",
            "ins-rezept-create-rezlinbl.p",
            "ins-rezept-btn-delbl.p",
            "chg-rezeipt-btn-delbl.p",
            "chg-rezeipt-chg-rezlinbl.p",
            "chg-rezeipt-btn-gobl.p",
            "chg-rezeipt-btn-go_1bl.p",
            "mk-rezept-create-new-recipebl.p",
            "mk-rezept-create-new-recipe_1bl.p"
        ))
    );

    private static final Set<String> INPUT_TABLE_ALLOWED_PROCEDURES = Collections.unmodifiableSet(
        new HashSet<>(Arrays.asList(
            "mk-rezept-create-new-recipebl.p",
            "mk-rezept-create-new-recipe_1bl.p"
        ))
    );

    private static String validateCall(
        String proc,
        List<Map<String, Object>> paramsSpec,
        boolean writeConfirmed,
        boolean strictPosition
    ) {
        if (proc == null) {
            return "Nama prosedur kosong.";
        }
        String norm = proc.trim().toLowerCase(Locale.ROOT);
        boolean isRead = RECIPE_READ_PROCEDURES.contains(norm);
        boolean isWrite = RECIPE_WRITE_PROCEDURES.contains(norm);
        if (!isRead && !isWrite) {
            return "Prosedur ditolak oleh guard F&B Recipe Slot 53 (di luar allowlist): " + norm;
        }
        if (isWrite && !writeConfirmed) {
            return "Prosedur tulis F&B Recipe memerlukan recipe_write_confirmed=true: " + norm;
        }
        if ("check-timebl.p".equals(norm)) {
            if (paramsSpec == null || paramsSpec.isEmpty()) {
                return "check-timebl.p wajib menyertakan parameter table-name='h-rezept'.";
            }
            if (strictPosition || paramsSpec.size() >= 4) {
                if (paramsSpec.size() != 9) {
                    return "check-timebl.p wajib tepat 9 parameter sesuai kontrak biner OpenEdge; diterima: "
                        + paramsSpec.size();
                }
                Map<String, Object> caseParam = paramsSpec.get(0);
                Map<String, Object> tblParam = paramsSpec.get(3);
                String caseMode = caseParam == null
                    ? ""
                    : asString(caseParam.get("mode"), "INPUT").trim().toUpperCase(Locale.ROOT);
                String caseType = caseParam == null
                    ? ""
                    : asString(caseParam.get("type"), "INTEGER").trim().toUpperCase(Locale.ROOT);
                Integer caseVal = caseParam == null ? null : tryParseInteger(caseParam.get("value"));
                if (!"INPUT".equals(caseMode)
                    || (!"INTEGER".equals(caseType) && !"INT".equals(caseType))
                    || caseVal == null
                    || (caseVal != 1 && caseVal != 2 && caseVal != 3)) {
                    return "check-timebl.p parameter posisi 0 (case-type) wajib INPUT INTEGER 1..3; diterima: "
                        + caseMode + " " + caseType + " " + caseVal;
                }
                String tblMode = tblParam == null
                    ? ""
                    : asString(tblParam.get("mode"), "INPUT").trim().toUpperCase(Locale.ROOT);
                String tblType = tblParam == null
                    ? ""
                    : asString(tblParam.get("type"), "CHARACTER").trim().toUpperCase(Locale.ROOT);
                String tblName = tblParam == null
                    ? ""
                    : asString(tblParam.get("value"), "").trim().toLowerCase(Locale.ROOT);
                if (!"INPUT".equals(tblMode) || !"CHARACTER".equals(tblType) || !"h-rezept".equals(tblName)) {
                    return "check-timebl.p parameter posisi 3 (table-name) wajib INPUT CHARACTER 'h-rezept'; diterima: "
                        + tblMode + " " + tblType + " " + tblName;
                }
            } else {
                boolean foundValid = false;
                for (Map<String, Object> p : paramsSpec) {
                    if (p != null && "table-name".equalsIgnoreCase(asString(p.get("name"), ""))) {
                        String tblName = asString(p.get("value"), "").trim().toLowerCase(Locale.ROOT);
                        if (!"h-rezept".equals(tblName)) {
                            return "check-timebl.p hanya diizinkan untuk table-name='h-rezept' pada scope Slot 53; diterima: "
                                + tblName;
                        }
                        foundValid = true;
                    }
                }
                if (!foundValid) {
                    return "check-timebl.p hanya diizinkan untuk table-name='h-rezept' pada scope Slot 53.";
                }
            }
        }
        if (paramsSpec != null) {
            for (int i = 0; i < paramsSpec.size(); i++) {
                Map<String, Object> p = paramsSpec.get(i);
                if (p == null) {
                    continue;
                }
                String modeStr = asString(p.get("mode"), "INPUT").trim().toUpperCase(Locale.ROOT);
                String typeStr = asString(p.get("type"), "CHARACTER").trim().toUpperCase(Locale.ROOT);
                if (("TEMP-TABLE".equals(typeStr) || "TABLE".equals(typeStr)) && !"OUTPUT".equals(modeStr)) {
                    String pname = asString(p.get("name"), "").trim().toLowerCase(Locale.ROOT);
                    if (!writeConfirmed
                        || !INPUT_TABLE_ALLOWED_PROCEDURES.contains(norm)
                        || i != 0
                        || !"INPUT".equals(modeStr)
                        || !"s-rezlin".equals(pname)) {
                        return "Parameter INPUT TEMP-TABLE ditolak pada prosedur " + norm
                            + " (pos=" + i + ", mode=" + modeStr + ", param=" + pname + ")";
                    }
                }
            }
        }
        return null;
    }

    @SuppressWarnings("unchecked")
    public static void main(String[] args) {
        try {
            String raw = readAllStdin();
            if (raw.trim().isEmpty()) {
                emitError("EMPTY_INPUT", "Payload stdin JSON kosong.");
                System.exit(2);
                return;
            }
            Map<String, Object> req = parseSimpleJsonObject(raw);
            String action = asString(req.get("action"), "").trim().toLowerCase(Locale.ROOT);
            boolean writeConfirmed = Boolean.TRUE.equals(req.get("recipe_write_confirmed"));

            if ("guard-check".equals(action)) {
                String proc = asString(req.get("procedure"), "").trim().toLowerCase(Locale.ROOT);
                List<Map<String, Object>> paramsSpec = (List<Map<String, Object>>) req.get("params");
                String violation = validateCall(proc, paramsSpec, writeConfirmed, false);
                if (violation != null) {
                    emitError("FORBIDDEN_PROCEDURE", violation);
                    System.exit(3);
                    return;
                }
                Map<String, Object> okResp = new LinkedHashMap<>();
                okResp.put("ok", true);
                okResp.put("action", action);
                okResp.put("procedure", proc);
                okResp.put("scope", "fb_recipe_slot53");
                okResp.put("recipe_write_confirmed", writeConfirmed);
                System.out.println(toJson(okResp));
                return;
            }

            String url = asString(req.get("appserver_url"), "").trim();
            String sessionModel = asString(req.get("session_model"), "session-free").trim().toLowerCase(Locale.ROOT);
            String runtimeDir = asString(req.get("runtime_dir"), "").trim();
            boolean useSsl = url.toLowerCase(Locale.ROOT).startsWith("appserverdcs://")
                || Boolean.TRUE.equals(req.get("ssl"));

            if (url.isEmpty()) {
                emitError("INVALID_REQUEST", "appserver_url wajib diisi.");
                System.exit(2);
                return;
            }

            boolean isBatch = "batch".equals(action);
            List<Map<String, Object>> callsToRun = new ArrayList<>();
            if (isBatch) {
                List<Object> rawCalls = (List<Object>) req.get("calls");
                if (rawCalls == null || rawCalls.isEmpty()) {
                    emitError("INVALID_REQUEST", "Kolom calls wajib diisi untuk action=batch.");
                    System.exit(2);
                    return;
                }
                for (Object item : rawCalls) {
                    if (!(item instanceof Map)) {
                        emitError("INVALID_REQUEST", "Setiap elemen calls harus berupa objek JSON.");
                        System.exit(2);
                        return;
                    }
                    Map<String, Object> callMap = (Map<String, Object>) item;
                    String p = asString(callMap.get("procedure"), "").trim().toLowerCase(Locale.ROOT);
                    List<Map<String, Object>> pSpec = (List<Map<String, Object>>) callMap.get("params");
                    boolean itemConfirmed = writeConfirmed && Boolean.TRUE.equals(callMap.get("recipe_write_confirmed"));
                    if (RECIPE_READ_PROCEDURES.contains(p)) {
                        itemConfirmed = writeConfirmed;
                    }
                    String violation = validateCall(p, pSpec, itemConfirmed, true);
                    if (violation != null) {
                        emitError("FORBIDDEN_PROCEDURE", violation);
                        System.exit(3);
                        return;
                    }
                    callsToRun.add(callMap);
                }
            } else if ("call".equals(action)) {
                String proc = asString(req.get("procedure"), "").trim().toLowerCase(Locale.ROOT);
                List<Map<String, Object>> singleParams = (List<Map<String, Object>>) req.get("params");
                String violation = validateCall(proc, singleParams, writeConfirmed, true);
                if (violation != null) {
                    emitError("FORBIDDEN_PROCEDURE", violation);
                    System.exit(3);
                    return;
                }
                Map<String, Object> single = new LinkedHashMap<>();
                single.put("procedure", proc);
                single.put("params", singleParams);
                callsToRun.add(single);
            } else {
                emitError("INVALID_REQUEST", "Action tidak dikenal: " + action);
                System.exit(2);
                return;
            }

            Connection conn = new Connection(url, "", "", "");
            conn.setSessionModel("session-free".equals(sessionModel) ? 1 : 0);
            if (useSsl) {
                conn.setNoHostVerify(true);
                if (!runtimeDir.isEmpty()) {
                    File certJar = new File(new File(runtimeDir, "certs"), "psccerts.jar");
                    if (certJar.isFile()) {
                        conn.setCertificateStore(certJar.getAbsolutePath());
                    }
                }
            }

            OpenAppObject appObj = null;
            try {
                appObj = new OpenAppObject(conn, "");
                if (isBatch) {
                    List<Map<String, Object>> results = new ArrayList<>();
                    for (Map<String, Object> callMap : callsToRun) {
                        String proc = asString(callMap.get("procedure"), "").trim().toLowerCase(Locale.ROOT);
                        List<Map<String, Object>> paramsSpec = (List<Map<String, Object>>) callMap.get("params");
                        if (paramsSpec == null) {
                            paramsSpec = new ArrayList<>();
                        }
                        Map<String, Object> itemRes = new LinkedHashMap<>();
                        itemRes.put("id", callMap.get("id"));
                        itemRes.put("procedure", proc);
                        try {
                            Map<String, Object> outs = invokeProcedure(appObj, proc, paramsSpec);
                            itemRes.put("ok", true);
                            itemRes.put("outputs", outs);
                        } catch (Throwable ex) {
                            Throwable cause = ex.getCause() != null ? ex.getCause() : ex;
                            String msg = cause.getMessage() != null ? cause.getMessage() : cause.getClass().getSimpleName();
                            itemRes.put("ok", false);
                            itemRes.put("error_code", "OPENEDGE_RECIPE_ERROR");
                            itemRes.put("detail", cause.getClass().getSimpleName() + ": " + msg);
                        }
                        results.add(itemRes);
                    }
                    Map<String, Object> resp = new LinkedHashMap<>();
                    resp.put("ok", true);
                    resp.put("action", action);
                    resp.put("scope", "fb_recipe_slot53");
                    resp.put("appserver_url", url);
                    resp.put("results", results);
                    System.out.println(toJson(resp));
                } else {
                    Map<String, Object> single = callsToRun.get(0);
                    String proc = asString(single.get("procedure"), "").trim().toLowerCase(Locale.ROOT);
                    List<Map<String, Object>> paramsSpec = (List<Map<String, Object>>) single.get("params");
                    if (paramsSpec == null) {
                        paramsSpec = new ArrayList<>();
                    }
                    Map<String, Object> outputs = invokeProcedure(appObj, proc, paramsSpec);
                    Map<String, Object> resp = new LinkedHashMap<>();
                    resp.put("ok", true);
                    resp.put("action", action);
                    resp.put("scope", "fb_recipe_slot53");
                    resp.put("procedure", proc);
                    resp.put("appserver_url", url);
                    resp.put("outputs", outputs);
                    System.out.println(toJson(resp));
                }
            } finally {
                if (appObj != null) {
                    try {
                        appObj._release();
                    } catch (Exception ignored) {
                        // Tutup koneksi bersih
                    }
                }
                try {
                    conn.releaseConnection();
                } catch (Exception ignored) {
                    // Tutup koneksi bersih
                }
            }
        } catch (Throwable ex) {
            Throwable cause = ex.getCause() != null ? ex.getCause() : ex;
            String msg = cause.getMessage() != null ? cause.getMessage() : cause.getClass().getSimpleName();
            emitError("OPENEDGE_RECIPE_ERROR", cause.getClass().getSimpleName() + ": " + msg);
            System.exit(1);
        }
    }

    private static Map<String, Object> invokeProcedure(
        OpenAppObject appObj,
        String proc,
        List<Map<String, Object>> paramsSpec
    ) throws Exception {
        ParamArray paramArray = new ParamArray(paramsSpec.size());
        int[] proTypes = new int[paramsSpec.size()];

        for (int i = 0; i < paramsSpec.size(); i++) {
            Map<String, Object> p = paramsSpec.get(i);
            String modeStr = asString(p.get("mode"), "INPUT").trim().toUpperCase(Locale.ROOT);
            int modeVal = "OUTPUT".equals(modeStr)
                ? ParamArrayMode.OUTPUT
                : ("INPUT-OUTPUT".equals(modeStr) || "INPUT_OUTPUT".equals(modeStr)
                    ? ParamArrayMode.INPUT_OUTPUT
                    : ParamArrayMode.INPUT);
            String typeStr = asString(p.get("type"), "CHARACTER").trim().toUpperCase(Locale.ROOT);
            proTypes[i] = mapProType(typeStr);
            Object val = p.get("value");
            bindParam(paramArray, i, typeStr, modeVal, val, p);
        }

        appObj.runProc(proc, paramArray);

        Map<String, Object> outputs = new LinkedHashMap<>();
        for (int i = 0; i < paramsSpec.size(); i++) {
            Map<String, Object> p = paramsSpec.get(i);
            String modeStr = asString(p.get("mode"), "INPUT").trim().toUpperCase(Locale.ROOT);
            if ("INPUT".equals(modeStr)) {
                continue;
            }
            String name = asString(p.get("name"), "param_" + i);
            Object outVal = paramArray.getOutputParameter(i);
            outputs.put(name, serializeOutputValue(outVal, proTypes[i]));
        }
        return outputs;
    }

    private static ResultSet buildInputResultSet(
        final List<Map<String, Object>> cols,
        final List<Map<String, Object>> rows,
        final ProResultSetMetaDataImpl meta
    ) {
        final List<Map<String, Object>> safeCols = cols == null ? Collections.<Map<String, Object>>emptyList() : cols;
        final List<Map<String, Object>> safeRows = rows == null ? Collections.<Map<String, Object>>emptyList() : rows;

        InvocationHandler handler = new InvocationHandler() {
            private int rowIdx = -1;
            private boolean lastWasNull = false;
            private boolean closed = false;

            private Object rawCell(int col1Based) {
                if (rowIdx < 0 || rowIdx >= safeRows.size() || col1Based < 1 || col1Based > safeCols.size()) {
                    lastWasNull = true;
                    return null;
                }
                Map<String, Object> col = safeCols.get(col1Based - 1);
                String cname = asString(col.get("name"), "");
                Object v = safeRows.get(rowIdx).get(cname);
                lastWasNull = (v == null);
                return v;
            }

            @Override
            public Object invoke(Object proxy, Method method, Object[] mArgs) throws Throwable {
                String m = method.getName();
                if ("next".equals(m)) {
                    rowIdx++;
                    return rowIdx < safeRows.size();
                }
                if ("close".equals(m)) {
                    closed = true;
                    return null;
                }
                if ("isClosed".equals(m)) {
                    return closed;
                }
                if ("wasNull".equals(m)) {
                    return lastWasNull;
                }
                if ("getMetaData".equals(m)) {
                    return meta;
                }
                if (mArgs != null && mArgs.length >= 1 && mArgs[0] instanceof Integer) {
                    int colIdx = ((Integer) mArgs[0]).intValue();
                    Object v = rawCell(colIdx);
                    if ("getObject".equals(m)) {
                        if (v == null) {
                            return null;
                        }
                        String t = asString(safeCols.get(colIdx - 1).get("type"), "CHARACTER").trim().toUpperCase(Locale.ROOT);
                        if (t.startsWith("INT64")) {
                            return toLong(v);
                        }
                        if (t.startsWith("INT")) {
                            return toInteger(v);
                        }
                        if (t.startsWith("DEC")) {
                            return toBigDecimal(v);
                        }
                        if (t.startsWith("LOG") || t.startsWith("BOOL")) {
                            return Boolean.valueOf(String.valueOf(v));
                        }
                        if (t.startsWith("DATE")) {
                            return parseDateCalendar(v, false, false);
                        }
                        return String.valueOf(v);
                    }
                    if ("getString".equals(m)) {
                        return v == null ? null : String.valueOf(v);
                    }
                    if ("getInt".equals(m)) {
                        Integer iv = toInteger(v);
                        return iv == null ? 0 : iv.intValue();
                    }
                    if ("getLong".equals(m)) {
                        Long lv = toLong(v);
                        return lv == null ? 0L : lv.longValue();
                    }
                    if ("getBigDecimal".equals(m)) {
                        return toBigDecimal(v);
                    }
                    if ("getDouble".equals(m)) {
                        BigDecimal dv = toBigDecimal(v);
                        return dv == null ? 0.0 : dv.doubleValue();
                    }
                    if ("getBoolean".equals(m)) {
                        return v != null && Boolean.parseBoolean(String.valueOf(v));
                    }
                    if ("getDate".equals(m)) {
                        if (v == null) {
                            return null;
                        }
                        GregorianCalendar gc = parseDateCalendar(v, false, false);
                        return gc == null ? null : new java.sql.Date(gc.getTimeInMillis());
                    }
                }
                Class<?> rt = method.getReturnType();
                if (rt == boolean.class) {
                    return false;
                }
                if (rt == int.class) {
                    return 0;
                }
                if (rt == long.class) {
                    return 0L;
                }
                if (rt == double.class) {
                    return 0.0;
                }
                return null;
            }
        };

        return (ResultSet) Proxy.newProxyInstance(
            ResultSet.class.getClassLoader(),
            new Class<?>[]{ResultSet.class},
            handler
        );
    }

    private static Integer tryParseInteger(Object val) {
        try {
            return toInteger(val);
        } catch (NumberFormatException ignored) {
            return null;
        }
    }

    private static Integer toInteger(Object val) {
        if (val == null) {
            return null;
        }
        if (val instanceof Number) {
            return ((Number) val).intValue();
        }
        String s = String.valueOf(val).trim();
        return s.isEmpty() ? null : Integer.valueOf(s);
    }

    private static Long toLong(Object val) {
        if (val == null) {
            return null;
        }
        if (val instanceof Number) {
            return ((Number) val).longValue();
        }
        String s = String.valueOf(val).trim();
        return s.isEmpty() ? null : Long.valueOf(s);
    }

    private static BigDecimal toBigDecimal(Object val) {
        if (val == null) {
            return null;
        }
        String ds = String.valueOf(val).trim();
        return ds.isEmpty() ? null : new BigDecimal(ds);
    }

    private static GregorianCalendar parseDateCalendar(Object val, boolean withTime, boolean withTz) {
        if (val == null) {
            return null;
        }
        String raw = String.valueOf(val).trim();
        if (raw.isEmpty()) {
            return null;
        }
        if (withTz) {
            OffsetDateTime odt = OffsetDateTime.parse(raw);
            return GregorianCalendar.from(odt.toZonedDateTime());
        }
        if (withTime && raw.contains("T")) {
            LocalDateTime ldt = LocalDateTime.parse(raw);
            return new GregorianCalendar(
                ldt.getYear(),
                ldt.getMonthValue() - 1,
                ldt.getDayOfMonth(),
                ldt.getHour(),
                ldt.getMinute(),
                ldt.getSecond()
            );
        }
        String datePart = raw.contains("T") ? raw.substring(0, raw.indexOf('T')) : raw;
        String[] parts = datePart.split("-");
        if (parts.length == 3) {
            return new GregorianCalendar(
                Integer.parseInt(parts[0]),
                Integer.parseInt(parts[1]) - 1,
                Integer.parseInt(parts[2])
            );
        }
        throw new IllegalArgumentException("Format tanggal OpenEdge tidak valid: " + raw);
    }

    @SuppressWarnings("unchecked")
    private static void bindParam(
        ParamArray paramArray,
        int idx,
        String typeStr,
        int modeVal,
        Object val,
        Map<String, Object> spec
    ) throws Exception {
        switch (typeStr) {
            case "INTEGER":
            case "INT":
                paramArray.addInteger(idx, toInteger(val), modeVal);
                break;
            case "INT64":
                paramArray.addInt64(idx, toLong(val), modeVal);
                break;
            case "RECID":
                paramArray.addRecid(idx, toLong(val), modeVal);
                break;
            case "DECIMAL":
                paramArray.addDecimal(idx, toBigDecimal(val), modeVal);
                break;
            case "LOGICAL":
            case "BOOLEAN":
                paramArray.addLogical(idx, val == null ? null : Boolean.valueOf(String.valueOf(val)), modeVal);
                break;
            case "DATE":
                paramArray.addDate(idx, parseDateCalendar(val, false, false), modeVal);
                break;
            case "DATETIME":
                paramArray.addDatetime(idx, parseDateCalendar(val, true, false), modeVal);
                break;
            case "DATETIME-TZ":
                paramArray.addDatetimeTZ(idx, parseDateCalendar(val, true, true), modeVal);
                break;
            case "RAW": {
                byte[] bval = null;
                if (val != null && !String.valueOf(val).trim().isEmpty()) {
                    bval = Base64.getDecoder().decode(String.valueOf(val).trim());
                }
                paramArray.addRaw(idx, bval, modeVal);
                break;
            }
            case "ROWID": {
                Rowid rval = null;
                if (val != null && !String.valueOf(val).trim().isEmpty()) {
                    rval = new Rowid(Base64.getDecoder().decode(String.valueOf(val).trim()));
                }
                paramArray.addRowid(idx, rval, modeVal);
                break;
            }
            case "LONGCHAR":
                paramArray.addLongchar(idx, val == null ? null : String.valueOf(val), modeVal);
                break;
            case "TEMP-TABLE":
            case "TABLE": {
                List<Map<String, Object>> cols = (List<Map<String, Object>>) spec.get("columns");
                int colCount = cols == null ? 0 : cols.size();
                ProResultSetMetaDataImpl meta = new ProResultSetMetaDataImpl(colCount);
                if (cols != null) {
                    for (int c = 0; c < cols.size(); c++) {
                        Map<String, Object> col = cols.get(c);
                        String cname = asString(col.get("name"), "col_" + (c + 1));
                        int extent = col.get("extent") instanceof Number ? ((Number) col.get("extent")).intValue() : 0;
                        int proType = mapProType(asString(col.get("type"), "CHARACTER"));
                        meta.setFieldMetaData(c + 1, cname, extent, proType);
                    }
                }
                ResultSet inRs = null;
                if (modeVal != ParamArrayMode.OUTPUT) {
                    List<Map<String, Object>> rows = (List<Map<String, Object>>) spec.get("rows");
                    inRs = buildInputResultSet(cols, rows, meta);
                }
                paramArray.addTable(idx, inRs, modeVal, meta);
                break;
            }
            default:
                paramArray.addCharacter(idx, val == null ? null : String.valueOf(val), modeVal);
                break;
        }
    }

    private static int mapProType(String dtype) {
        String up = dtype.trim().toUpperCase(Locale.ROOT);
        if (up.startsWith("INT64")) {
            return Parameter.PRO_INT64;
        }
        if (up.startsWith("INT")) {
            return Parameter.PRO_INTEGER;
        }
        if (up.startsWith("DEC")) {
            return Parameter.PRO_DECIMAL;
        }
        if (up.startsWith("LOG") || up.startsWith("BOOL")) {
            return Parameter.PRO_LOGICAL;
        }
        if (up.startsWith("DATETIME-TZ")) {
            return Parameter.PRO_DATETIMETZ;
        }
        if (up.startsWith("DATETIME")) {
            return Parameter.PRO_DATETIME;
        }
        if (up.startsWith("DATE")) {
            return Parameter.PRO_DATE;
        }
        if (up.startsWith("RECID")) {
            return Parameter.PRO_RECID;
        }
        if (up.startsWith("ROWID")) {
            return Parameter.PRO_ROWID;
        }
        if (up.startsWith("RAW")) {
            return Parameter.PRO_RAW;
        }
        if (up.startsWith("BLOB")) {
            return Parameter.PRO_BLOB;
        }
        if (up.startsWith("CLOB")) {
            return Parameter.PRO_CLOB;
        }
        if (up.startsWith("LONGCHAR")) {
            return Parameter.PRO_LONGCHAR;
        }
        return Parameter.PRO_CHARACTER;
    }

    private static Object serializeOutputValue(Object value, int scalarProType) throws Exception {
        if (value == null) {
            return null;
        }
        if (value instanceof ResultSet) {
            ResultSet rs = (ResultSet) value;
            ResultSetMetaData md = rs.getMetaData();
            List<Map<String, Object>> rows = new ArrayList<>();
            if (md instanceof ProResultSetMetaData) {
                ProResultSetMetaData pmd = (ProResultSetMetaData) md;
                int fieldCount = pmd.getFieldCount();
                while (rs.next()) {
                    Map<String, Object> row = new LinkedHashMap<>();
                    int colIdx = 1;
                    for (int f = 1; f <= fieldCount; f++) {
                        String fname = pmd.getFieldName(f);
                        int extent = pmd.getFieldExtent(f);
                        int proType = pmd.getFieldProType(f);
                        if (extent > 0) {
                            List<Object> arr = new ArrayList<>(extent);
                            for (int e = 0; e < extent; e++) {
                                arr.add(serializeScalar(rs.getObject(colIdx++), proType));
                            }
                            row.put(fname, arr);
                        } else {
                            row.put(fname, serializeScalar(rs.getObject(colIdx++), proType));
                        }
                    }
                    rows.add(row);
                }
            } else {
                int cols = md.getColumnCount();
                while (rs.next()) {
                    Map<String, Object> row = new LinkedHashMap<>();
                    for (int i = 1; i <= cols; i++) {
                        String colName = md.getColumnName(i);
                        row.put(colName, serializeScalar(rs.getObject(i), Parameter.PRO_CHARACTER));
                    }
                    rows.add(row);
                }
            }
            rs.close();
            return rows;
        }
        return serializeScalar(value, scalarProType);
    }

    private static Object serializeScalar(Object cell, int proType) {
        if (cell == null) {
            return null;
        }
        if (cell instanceof byte[]) {
            return Base64.getEncoder().encodeToString((byte[]) cell);
        }
        if (cell instanceof Rowid) {
            byte[] bytes = ((Rowid) cell).getBytes();
            return bytes == null ? null : Base64.getEncoder().encodeToString(bytes);
        }
        if (cell.getClass().isArray()) {
            int len = Array.getLength(cell);
            List<Object> arr = new ArrayList<>(len);
            for (int i = 0; i < len; i++) {
                arr.add(serializeScalar(Array.get(cell, i), proType));
            }
            return arr;
        }
        if (cell instanceof GregorianCalendar) {
            GregorianCalendar gc = (GregorianCalendar) cell;
            String pattern;
            if (proType == Parameter.PRO_DATETIMETZ) {
                pattern = "yyyy-MM-dd'T'HH:mm:ss.SSSXXX";
            } else if (proType == Parameter.PRO_DATETIME) {
                pattern = "yyyy-MM-dd'T'HH:mm:ss.SSS";
            } else {
                pattern = "yyyy-MM-dd";
            }
            SimpleDateFormat fmt = new SimpleDateFormat(pattern, Locale.ROOT);
            TimeZone tz = gc.getTimeZone();
            if (tz != null) {
                fmt.setTimeZone(tz);
            }
            return fmt.format(gc.getTime());
        }
        if (cell instanceof java.sql.Date) {
            return cell.toString();
        }
        if (cell instanceof Number || cell instanceof Boolean) {
            return cell;
        }
        return String.valueOf(cell);
    }

    private static String readAllStdin() throws Exception {
        StringBuilder sb = new StringBuilder();
        try (BufferedReader br = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8))) {
            char[] buf = new char[4096];
            int n;
            while ((n = br.read(buf)) != -1) {
                sb.append(buf, 0, n);
            }
        }
        return sb.toString();
    }

    private static String asString(Object val, String fallback) {
        return val == null ? fallback : String.valueOf(val);
    }

    private static void emitError(String code, String detail) {
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("ok", false);
        out.put("error_code", code);
        out.put("detail", detail);
        System.out.println(toJson(out));
    }

    private static final class JsonParser {
        private final String s;
        private int p = 0;

        JsonParser(String s) {
            this.s = s;
        }

        Object parseValue() {
            skipWs();
            if (p >= s.length()) {
                throw new IllegalArgumentException("Unexpected end of JSON");
            }
            char c = s.charAt(p);
            if (c == '{') {
                return parseObject();
            }
            if (c == '[') {
                return parseArray();
            }
            if (c == '"') {
                return parseString();
            }
            if (c == 't' && s.startsWith("true", p)) {
                p += 4;
                return Boolean.TRUE;
            }
            if (c == 'f' && s.startsWith("false", p)) {
                p += 5;
                return Boolean.FALSE;
            }
            if (c == 'n' && s.startsWith("null", p)) {
                p += 4;
                return null;
            }
            return parseNumber();
        }

        Map<String, Object> parseObject() {
            Map<String, Object> map = new LinkedHashMap<>();
            p++;
            skipWs();
            if (p < s.length() && s.charAt(p) == '}') {
                p++;
                return map;
            }
            while (p < s.length()) {
                skipWs();
                String key = parseString();
                skipWs();
                if (p >= s.length() || s.charAt(p) != ':') {
                    throw new IllegalArgumentException("Expected ':' at pos " + p);
                }
                p++;
                map.put(key, parseValue());
                skipWs();
                if (p < s.length() && s.charAt(p) == ',') {
                    p++;
                    continue;
                }
                if (p < s.length() && s.charAt(p) == '}') {
                    p++;
                    return map;
                }
                throw new IllegalArgumentException("Expected ',' or '}' at pos " + p);
            }
            throw new IllegalArgumentException("Unterminated object");
        }

        List<Object> parseArray() {
            List<Object> list = new ArrayList<>();
            p++;
            skipWs();
            if (p < s.length() && s.charAt(p) == ']') {
                p++;
                return list;
            }
            while (p < s.length()) {
                list.add(parseValue());
                skipWs();
                if (p < s.length() && s.charAt(p) == ',') {
                    p++;
                    continue;
                }
                if (p < s.length() && s.charAt(p) == ']') {
                    p++;
                    return list;
                }
                throw new IllegalArgumentException("Expected ',' or ']' at pos " + p);
            }
            throw new IllegalArgumentException("Unterminated array");
        }

        String parseString() {
            if (s.charAt(p) != '"') {
                throw new IllegalArgumentException("Expected '\"' at pos " + p);
            }
            p++;
            StringBuilder sb = new StringBuilder();
            while (p < s.length()) {
                char c = s.charAt(p++);
                if (c == '"') {
                    return sb.toString();
                }
                if (c == '\\') {
                    if (p >= s.length()) {
                        throw new IllegalArgumentException("Invalid escape");
                    }
                    char e = s.charAt(p++);
                    switch (e) {
                        case '"': sb.append('"'); break;
                        case '\\': sb.append('\\'); break;
                        case '/': sb.append('/'); break;
                        case 'b': sb.append('\b'); break;
                        case 'f': sb.append('\f'); break;
                        case 'n': sb.append('\n'); break;
                        case 'r': sb.append('\r'); break;
                        case 't': sb.append('\t'); break;
                        case 'u':
                            String hex = s.substring(p, p + 4);
                            sb.append((char) Integer.parseInt(hex, 16));
                            p += 4;
                            break;
                        default:
                            sb.append(e);
                    }
                } else {
                    sb.append(c);
                }
            }
            throw new IllegalArgumentException("Unterminated string");
        }

        Number parseNumber() {
            int start = p;
            while (p < s.length()) {
                char c = s.charAt(p);
                if ((c >= '0' && c <= '9') || c == '-' || c == '+' || c == '.' || c == 'e' || c == 'E') {
                    p++;
                } else {
                    break;
                }
            }
            String tok = s.substring(start, p);
            if (tok.contains(".") || tok.contains("e") || tok.contains("E")) {
                return Double.parseDouble(tok);
            }
            long lv = Long.parseLong(tok);
            if (lv >= Integer.MIN_VALUE && lv <= Integer.MAX_VALUE) {
                return (int) lv;
            }
            return lv;
        }

        void skipWs() {
            while (p < s.length() && Character.isWhitespace(s.charAt(p))) {
                p++;
            }
        }
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> parseSimpleJsonObject(String raw) {
        Object parsed = new JsonParser(raw).parseValue();
        if (!(parsed instanceof Map)) {
            throw new IllegalArgumentException("Payload JSON harus berupa objek.");
        }
        return (Map<String, Object>) parsed;
    }

    private static String toJson(Object obj) {
        if (obj == null) {
            return "null";
        }
        if (obj instanceof Boolean || obj instanceof Number) {
            return String.valueOf(obj);
        }
        if (obj instanceof String) {
            return quoteJson((String) obj);
        }
        if (obj instanceof Map<?, ?>) {
            StringBuilder sb = new StringBuilder("{");
            boolean first = true;
            for (Map.Entry<?, ?> e : ((Map<?, ?>) obj).entrySet()) {
                if (!first) {
                    sb.append(',');
                }
                first = false;
                sb.append(quoteJson(String.valueOf(e.getKey()))).append(':').append(toJson(e.getValue()));
            }
            return sb.append('}').toString();
        }
        if (obj instanceof List<?>) {
            StringBuilder sb = new StringBuilder("[");
            boolean first = true;
            for (Object item : (List<?>) obj) {
                if (!first) {
                    sb.append(',');
                }
                first = false;
                sb.append(toJson(item));
            }
            return sb.append(']').toString();
        }
        return quoteJson(String.valueOf(obj));
    }

    private static String quoteJson(String s) {
        StringBuilder sb = new StringBuilder("\"");
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            switch (c) {
                case '"': sb.append("\\\""); break;
                case '\\': sb.append("\\\\"); break;
                case '\b': sb.append("\\b"); break;
                case '\f': sb.append("\\f"); break;
                case '\n': sb.append("\\n"); break;
                case '\r': sb.append("\\r"); break;
                case '\t': sb.append("\\t"); break;
                default:
                    if (c < 0x20) {
                        sb.append(String.format("\\u%04x", (int) c));
                    } else {
                        sb.append(c);
                    }
            }
        }
        return sb.append('"').toString();
    }
}
