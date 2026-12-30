import java.io.BufferedReader;
import java.io.File;
import java.io.InputStreamReader;
import java.lang.reflect.Constructor;
import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.math.BigDecimal;
import java.net.URL;
import java.net.URLClassLoader;
import java.nio.charset.StandardCharsets;
import java.sql.ResultSet;
import java.sql.ResultSetMetaData;
import java.text.SimpleDateFormat;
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
import java.util.regex.Pattern;

/**
 * Jembatan resmi Progress OpenEdge Java OpenClient BACA-SAJA (read-only) untuk e1-VHP Ubuntu.
 *
 * Prinsip keselamatan:
 * - Hanya menerima permintaan JSON lewat stdin (tidak ada kredensial di argv).
 * - Memuat o4glrt.jar secara dinamis lewat URLClassLoader (kompilasi bersih di OpenJDK 17
 *   sebelum o4glrt.jar disalin dari C:\OpenEdge\java\ milik pemilik).
 * - Menegakkan allowlist keras: hanya prosedur ^read-[a-z0-9][a-z0-9_-]*bl\.p$ yang boleh
 *   dieksekusi ke AppServer (menolak seluruh prosedur tulis/ubah/hapus).
 * - Tidak pernah mencetak password atau kredensial ke stdout/stderr.
 */
public final class OpenEdgeReadOnlyBridge {
    private static final Pattern READONLY_PROC_PATTERN = Pattern.compile("^read-[a-z0-9][a-z0-9_-]*bl\\.p$");
    private static final Set<String> BLOCKED_WRITE_RISK_PROCEDURES = Collections.unmodifiableSet(
        new HashSet<>(Arrays.asList(
            "read-checklistbl.p",
            "read-onlinetaxbl.p",
            "read-bill-line1bl.p",
            "read-mc1-btn-exitbl.p",
            "read-countersbl.p",
            "read-akt-custbl.p"
        ))
    );
    private static final Set<Integer> SAFE_GL_ACCT_CASE_TYPES = Collections.unmodifiableSet(
        new HashSet<>(Arrays.asList(1, 2, 3, 4, 5, 6, 7))
    );
    private static final Set<String> EXTRA_VERIFIED_READONLY_PROCEDURES = Collections.unmodifiableSet(
        new HashSet<>(Arrays.asList(
            "stock-inlistbl.p",
            "stock-outlist-btn-gobl.p",
            "stock-translist-btn-gobl.p",
            "dump-gl-acctbl.p",
            "dump-l-lagerbl.p",
            "dump-l-untergrupbl.p",
            "dump-h-artikelbl.p",
            "dump-wgrpdepbl.p",
            "dump-h-rezeptbl.p",
            "dump-h-rezlinbl.p",
            "prepare-recipe-listbl.p",
            "dump-l-bestandbl.p",
            "dump-l-opbl.p",
            "dump-l-besthisbl.p",
            "dump-l-ophisbl.p",
            "stock-houtgoing-btn-gobl.p",
            "prepare-sall-onhandhisbl.p",
            "sall-onhandhis-btn-gobl.p",
            "cr-matreconhisbl.p"
        ))
    );

    public static void main(String[] args) {
        try {
            String rawInput = readAllStdin();
            if (rawInput.trim().isEmpty()) {
                emitError("INVALID_REQUEST", "Masukan stdin JSON kosong.");
                System.exit(2);
                return;
            }
            Map<String, Object> req = parseSimpleJsonObject(rawInput);
            String action = asString(req.get("action"), "").trim().toLowerCase();
            if (action.isEmpty()) {
                emitError("INVALID_REQUEST", "Kolom action wajib diisi (verify-runtime|auth-check|call-read).");
                System.exit(2);
                return;
            }

            if ("guard-check".equals(action)) {
                String proc = asString(req.get("procedure"), "").trim().toLowerCase(Locale.ROOT);
                @SuppressWarnings("unchecked")
                List<Map<String, Object>> gParams = (List<Map<String, Object>>) req.get("params");
                String violation = validateReadOnlyCall(proc, gParams, gParams != null);
                if (violation != null) {
                    emitError("FORBIDDEN_PROCEDURE", violation);
                    System.exit(3);
                    return;
                }
                Map<String, Object> out = new LinkedHashMap<>();
                out.put("ok", true);
                out.put("action", "guard-check");
                out.put("procedure", proc);
                out.put("readonly_enforced", true);
                System.out.println(toJson(out));
                return;
            }

            String runtimeDir = asString(req.get("runtime_dir"), "");
            String jarPath = asString(req.get("o4glrt_jar"), "");
            String targetUrl = asString(req.get("appserver_url"), "").trim();
            boolean useSsl = targetUrl.toLowerCase().startsWith("appserverdcs://")
                || Boolean.TRUE.equals(req.get("ssl"));
            List<URL> jarUrls = collectJarUrls(runtimeDir, jarPath, useSsl);
            if (jarUrls.isEmpty()) {
                emitError(
                    "RUNTIME_JAR_MISSING",
                    "o4glrt.jar tidak ditemukan. Salin C:\\OpenEdge\\java\\o4glrt.jar dari PC Windows e1-VHP ke "
                        + runtimeDir
                );
                System.exit(4);
                return;
            }

            try (URLClassLoader loader = new URLClassLoader(
                jarUrls.toArray(new URL[0]),
                OpenEdgeReadOnlyBridge.class.getClassLoader()
            )) {
                Class<?> connCls = loader.loadClass("com.progress.open4gl.javaproxy.Connection");
                Class<?> appObjCls = loader.loadClass("com.progress.open4gl.javaproxy.OpenAppObject");
                Class<?> paramArrCls = loader.loadClass("com.progress.open4gl.javaproxy.ParamArray");
                Class<?> paramModeCls = loader.loadClass("com.progress.open4gl.javaproxy.ParamArrayMode");

                if ("verify-runtime".equals(action)) {
                    Class<?> rsMetaImplCls = loader.loadClass("com.progress.open4gl.ProResultSetMetaDataImpl");
                    Map<String, Object> out = new LinkedHashMap<>();
                    out.put("ok", true);
                    out.put("action", "verify-runtime");
                    out.put("loaded_jars", jarUrls.size());
                    out.put("ssl_mode", useSsl);
                    out.put("connection_class", connCls.getName());
                    out.put("open_app_object_class", appObjCls.getName());
                    out.put("param_array_class", paramArrCls.getName());
                    out.put("resultset_metadata_class", rsMetaImplCls.getName());
                    System.out.println(toJson(out));
                    return;
                }

                String proc = asString(req.get("procedure"), "").trim().toLowerCase(Locale.ROOT);
                if ("auth-check".equals(action) && proc.isEmpty()) {
                    proc = "read-bedienerbl.p";
                }
                @SuppressWarnings("unchecked")
                List<Map<String, Object>> paramsSpec = (List<Map<String, Object>>) req.get("params");
                if (paramsSpec == null) {
                    paramsSpec = new ArrayList<>();
                }
                String violation = validateReadOnlyCall(proc, paramsSpec, true);
                if (violation != null) {
                    emitError("FORBIDDEN_PROCEDURE", violation);
                    System.exit(3);
                    return;
                }

                String url = asString(req.get("appserver_url"), "").trim();
                if (url.isEmpty()) {
                    emitError("INVALID_REQUEST", "appserver_url wajib diisi.");
                    System.exit(2);
                    return;
                }
                String sessionModel = asString(req.get("session_model"), "session-free").trim().toLowerCase();

                Object conn = null;
                Object appObj = null;
                try {
                    Constructor<?> connCtor = connCls.getConstructor(
                        String.class, String.class, String.class, String.class
                    );
                    conn = connCtor.newInstance(url, "", "", "");
                    Method setSessionModel = connCls.getMethod("setSessionModel", int.class);
                    setSessionModel.invoke(conn, "session-free".equals(sessionModel) ? 1 : 0);
                    if (useSsl) {
                        connCls.getMethod("setNoHostVerify", boolean.class).invoke(conn, Boolean.TRUE);
                        if (runtimeDir != null && !runtimeDir.trim().isEmpty()) {
                            File certJar = new File(new File(runtimeDir.trim(), "certs"), "psccerts.jar");
                            if (certJar.isFile()) {
                                connCls.getMethod("setCertificateStore", String.class)
                                    .invoke(conn, certJar.getAbsolutePath());
                            }
                        }
                    }

                    Constructor<?> aoCtor = appObjCls.getConstructor(connCls, String.class);
                    appObj = aoCtor.newInstance(conn, "");

                    Constructor<?> paCtor = paramArrCls.getConstructor(int.class);
                    Object paramArray = paCtor.newInstance(paramsSpec.size());

                    int modeIn = getIntConstant(paramModeCls, "INPUT", 1);
                    int modeOut = getIntConstant(paramModeCls, "OUTPUT", 2);
                    int modeInOut = getIntConstant(paramModeCls, "INPUT_OUTPUT", 3);

                    for (int i = 0; i < paramsSpec.size(); i++) {
                        Map<String, Object> p = paramsSpec.get(i);
                        String modeStr = asString(p.get("mode"), "INPUT").trim().toUpperCase();
                        int modeVal = "OUTPUT".equals(modeStr)
                            ? modeOut
                            : ("INPUT-OUTPUT".equals(modeStr) || "INPUT_OUTPUT".equals(modeStr) ? modeInOut : modeIn);
                        String typeStr = asString(p.get("type"), "CHARACTER").trim().toUpperCase();
                        Object val = p.get("value");

                        bindParam(loader, paramArrCls, paramArray, i, typeStr, modeVal, val, p);
                    }

                    Method runProc = appObjCls.getMethod("runProc", String.class, paramArrCls);
                    runProc.invoke(appObj, proc, paramArray);

                    Method getOut = paramArrCls.getMethod("getOutputParameter", int.class);
                    Map<String, Object> outputs = new LinkedHashMap<>();
                    for (int i = 0; i < paramsSpec.size(); i++) {
                        Map<String, Object> p = paramsSpec.get(i);
                        String modeStr = asString(p.get("mode"), "INPUT").trim().toUpperCase();
                        if ("INPUT".equals(modeStr)) {
                            continue;
                        }
                        String name = asString(p.get("name"), "param_" + i);
                        Object outVal = getOut.invoke(paramArray, i);
                        outputs.put(name, serializeOutputValue(outVal));
                    }

                    Map<String, Object> resp = new LinkedHashMap<>();
                    resp.put("ok", true);
                    resp.put("action", action);
                    resp.put("procedure", proc);
                    resp.put("appserver_url", url);
                    resp.put("readonly_enforced", true);
                    resp.put("outputs", outputs);
                    System.out.println(toJson(resp));
                } finally {
                    safeInvokeNoArg(appObj, "_release");
                    safeInvokeNoArg(conn, "releaseConnection");
                    safeInvokeNoArg(conn, "release");
                }
            }
        } catch (ClassNotFoundException cnf) {
            emitError("OPENCLIENT_CLASS_MISSING", "Kelas OpenClient tidak ditemukan di JAR runtime: " + cnf.getMessage());
            System.exit(5);
        } catch (Throwable ex) {
            Throwable cause = ex.getCause() != null ? ex.getCause() : ex;
            String msg = cause.getMessage() != null ? cause.getMessage() : cause.getClass().getSimpleName();
            emitError("OPENEDGE_BRIDGE_ERROR", cause.getClass().getSimpleName() + ": " + msg);
            System.exit(1);
        }
    }

    static boolean isAllowedReadOnlyProcedure(String proc) {
        if (proc == null) {
            return false;
        }
        String norm = proc.trim().toLowerCase(Locale.ROOT);
        if (EXTRA_VERIFIED_READONLY_PROCEDURES.contains(norm)) {
            return true;
        }
        return READONLY_PROC_PATTERN.matcher(norm).matches()
            && !BLOCKED_WRITE_RISK_PROCEDURES.contains(norm);
    }

    static String validateReadOnlyCall(String proc, List<Map<String, Object>> paramsSpec, boolean enforceCaseTypes) {
        String norm = proc == null ? "" : proc.trim().toLowerCase(Locale.ROOT);
        if (!isAllowedReadOnlyProcedure(norm)) {
            return "Prosedur ditolak oleh guard baca-saja Java (hanya read-*bl.p aman baca-saja yang diizinkan): " + norm;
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
                    return "Parameter TEMP-TABLE non-OUTPUT ditolak oleh guard baca-saja Java pada " + norm;
                }
            }
        }
        if (enforceCaseTypes && "read-gl-acctbl.p".equals(norm)) {
            Integer ct = null;
            if (paramsSpec != null && !paramsSpec.isEmpty()) {
                for (int i = 0; i < paramsSpec.size(); i++) {
                    Map<String, Object> p = paramsSpec.get(i);
                    if (p == null) {
                        continue;
                    }
                    String pname = asString(p.get("name"), "").trim().toLowerCase(Locale.ROOT);
                    if (i == 0 || "case-type".equals(pname)) {
                        Object v = p.get("value");
                        if (v instanceof Number) {
                            ct = ((Number) v).intValue();
                        } else if (v != null && !String.valueOf(v).trim().isEmpty()) {
                            try {
                                ct = Integer.valueOf(String.valueOf(v).trim());
                            } catch (NumberFormatException ignored) {
                                ct = null;
                            }
                        }
                        if ("case-type".equals(pname)) {
                            break;
                        }
                    }
                }
            }
            if (ct == null || !SAFE_GL_ACCT_CASE_TYPES.contains(ct)) {
                return "read-gl-acctbl.p hanya mengizinkan case-type 1..7 (case-type=8 mengeksekusi DELETE gl-acct di Cloud); diterima: " + ct;
            }
        }
        return null;
    }

    private static List<URL> collectJarUrls(String runtimeDir, String explicitJar, boolean useSsl) throws Exception {
        List<URL> urls = new ArrayList<>();
        File dir = (runtimeDir != null && !runtimeDir.trim().isEmpty()) ? new File(runtimeDir.trim()) : null;

        // Pilih tepat satu runtime OpenClient agar tidak terjadi bayangan kelas ganda
        if (useSsl && dir != null) {
            File sslJar = new File(new File(dir, "ssl"), "o4glrts.jar");
            if (sslJar.isFile()) {
                urls.add(sslJar.toURI().toURL());
            }
        }
        if (urls.isEmpty() && explicitJar != null && !explicitJar.trim().isEmpty()) {
            File f = new File(explicitJar.trim());
            if (f.isFile()) {
                urls.add(f.toURI().toURL());
            }
        }
        if (urls.isEmpty() && dir != null) {
            File fallback = new File(dir, "o4glrt.jar");
            if (fallback.isFile()) {
                urls.add(fallback.toURI().toURL());
            }
        }
        if (dir != null) {
            File msgJar = new File(dir, "messages.jar");
            if (msgJar.isFile()) {
                URL u = msgJar.toURI().toURL();
                if (!urls.contains(u)) {
                    urls.add(u);
                }
            }
        }
        return urls;
    }

    private static int getIntConstant(Class<?> cls, String name, int fallback) {
        try {
            Field f = cls.getField(name);
            return f.getInt(null);
        } catch (Exception ignored) {
            return fallback;
        }
    }

    @SuppressWarnings("unchecked")
    private static void bindParam(
        URLClassLoader loader,
        Class<?> paramArrCls,
        Object paramArray,
        int idx,
        String typeStr,
        int modeVal,
        Object val,
        Map<String, Object> spec
    ) throws Exception {
        switch (typeStr) {
            case "INTEGER":
            case "INT": {
                Integer ival = val == null ? null : ((Number) val).intValue();
                paramArrCls.getMethod("addInteger", int.class, Integer.class, int.class)
                    .invoke(paramArray, idx, ival, modeVal);
                break;
            }
            case "DECIMAL": {
                BigDecimal dval = val == null ? null : new BigDecimal(String.valueOf(val));
                paramArrCls.getMethod("addDecimal", int.class, BigDecimal.class, int.class)
                    .invoke(paramArray, idx, dval, modeVal);
                break;
            }
            case "LOGICAL":
            case "BOOLEAN": {
                Boolean bval = val == null ? null : Boolean.valueOf(String.valueOf(val));
                paramArrCls.getMethod("addLogical", int.class, Boolean.class, int.class)
                    .invoke(paramArray, idx, bval, modeVal);
                break;
            }
            case "DATE": {
                GregorianCalendar cal = null;
                if (val != null && !String.valueOf(val).trim().isEmpty()) {
                    String[] parts = String.valueOf(val).trim().split("-");
                    if (parts.length == 3) {
                        cal = new GregorianCalendar(
                            Integer.parseInt(parts[0]),
                            Integer.parseInt(parts[1]) - 1,
                            Integer.parseInt(parts[2])
                        );
                    }
                }
                paramArrCls.getMethod("addDate", int.class, GregorianCalendar.class, int.class)
                    .invoke(paramArray, idx, cal, modeVal);
                break;
            }
            case "TEMP-TABLE":
            case "TABLE": {
                Class<?> rsMetaImplCls = loader.loadClass("com.progress.open4gl.ProResultSetMetaDataImpl");
                Class<?> paramTypeCls = loader.loadClass("com.progress.open4gl.Parameter");
                List<Map<String, Object>> cols = (List<Map<String, Object>>) spec.get("columns");
                int colCount = cols == null ? 0 : cols.size();
                Object meta = rsMetaImplCls.getConstructor(int.class).newInstance(colCount);
                if (cols != null) {
                    Method setFieldMeta = rsMetaImplCls.getMethod(
                        "setFieldMetaData", int.class, String.class, int.class, int.class
                    );
                    for (int c = 0; c < cols.size(); c++) {
                        Map<String, Object> col = cols.get(c);
                        String cname = asString(col.get("name"), "col_" + (c + 1));
                        int extent = col.get("extent") instanceof Number ? ((Number) col.get("extent")).intValue() : 0;
                        int proType = mapProType(paramTypeCls, asString(col.get("type"), "CHARACTER"));
                        setFieldMeta.invoke(meta, c + 1, cname, extent, proType);
                    }
                }
                paramArrCls.getMethod("addTable", int.class, ResultSet.class, int.class, rsMetaImplCls)
                    .invoke(paramArray, idx, null, modeVal, meta);
                break;
            }
            default: {
                String sval = val == null ? null : String.valueOf(val);
                paramArrCls.getMethod("addCharacter", int.class, String.class, int.class)
                    .invoke(paramArray, idx, sval, modeVal);
                break;
            }
        }
    }

    private static int mapProType(Class<?> paramTypeCls, String dtype) {
        String up = dtype.trim().toUpperCase();
        if (up.startsWith("INT64")) {
            return getIntConstant(paramTypeCls, "PRO_INT64", 41);
        }
        if (up.startsWith("INT")) {
            return getIntConstant(paramTypeCls, "PRO_INTEGER", 4);
        }
        if (up.startsWith("DEC")) {
            return getIntConstant(paramTypeCls, "PRO_DECIMAL", 5);
        }
        if (up.startsWith("LOG")) {
            return getIntConstant(paramTypeCls, "PRO_LOGICAL", 3);
        }
        if (up.startsWith("DATETIME-TZ")) {
            return getIntConstant(paramTypeCls, "PRO_DATETIMETZ", 40);
        }
        if (up.startsWith("DATETIME")) {
            return getIntConstant(paramTypeCls, "PRO_DATETIME", 34);
        }
        if (up.startsWith("DATE")) {
            return getIntConstant(paramTypeCls, "PRO_DATE", 2);
        }
        if (up.startsWith("RECID")) {
            return getIntConstant(paramTypeCls, "PRO_RECID", 7);
        }
        if (up.startsWith("RAW")) {
            return getIntConstant(paramTypeCls, "PRO_RAW", 8);
        }
        if (up.startsWith("BLOB")) {
            return getIntConstant(paramTypeCls, "PRO_BLOB", 18);
        }
        if (up.startsWith("CLOB")) {
            return getIntConstant(paramTypeCls, "PRO_CLOB", 19);
        }
        return getIntConstant(paramTypeCls, "PRO_CHARACTER", 1);
    }

    private static Object serializeOutputValue(Object value) throws Exception {
        if (value == null) {
            return null;
        }
        if (value instanceof ResultSet) {
            ResultSet rs = (ResultSet) value;
            ResultSetMetaData md = rs.getMetaData();
            List<Map<String, Object>> rows = new ArrayList<>();
            boolean hasProMeta = false;
            Method getFieldCount = null;
            Method getFieldName = null;
            Method getFieldExtent = null;
            Method getFieldProType = null;
            try {
                Class<?> mdCls = md.getClass();
                getFieldCount = mdCls.getMethod("getFieldCount");
                getFieldName = mdCls.getMethod("getFieldName", int.class);
                getFieldExtent = mdCls.getMethod("getFieldExtent", int.class);
                getFieldProType = mdCls.getMethod("getFieldProType", int.class);
                hasProMeta = true;
            } catch (NoSuchMethodException ignored) {
                hasProMeta = false;
            }
            if (hasProMeta) {
                int fieldCount = ((Number) getFieldCount.invoke(md)).intValue();
                while (rs.next()) {
                    Map<String, Object> row = new LinkedHashMap<>();
                    int colIdx = 1;
                    for (int f = 1; f <= fieldCount; f++) {
                        String fname = String.valueOf(getFieldName.invoke(md, f));
                        int extent = ((Number) getFieldExtent.invoke(md, f)).intValue();
                        int proType = ((Number) getFieldProType.invoke(md, f)).intValue();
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
                        Object cell = rs.getObject(i);
                        row.put(colName, serializeScalar(cell, 1));
                    }
                    rows.add(row);
                }
            }
            rs.close();
            return rows;
        }
        return serializeScalar(value, 2);
    }

    private static Object serializeScalar(Object cell, int proType) {
        if (cell == null) {
            return null;
        }
        if (cell instanceof byte[]) {
            return Base64.getEncoder().encodeToString((byte[]) cell);
        }
        if (cell instanceof GregorianCalendar) {
            GregorianCalendar gc = (GregorianCalendar) cell;
            String pattern = proType == 40
                ? "yyyy-MM-dd'T'HH:mm:ss.SSSXXX"
                : (proType == 34 ? "yyyy-MM-dd'T'HH:mm:ss.SSS" : "yyyy-MM-dd");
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

    private static void safeInvokeNoArg(Object target, String methodName) {
        if (target == null) {
            return;
        }
        try {
            Method m = target.getClass().getMethod(methodName);
            m.invoke(target);
        } catch (Exception ignored) {
            // Abaikan bila metode tutup berbeda antar versi OpenEdge OpenClient
        }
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

    // Minimal RFC 8259 JSON parser & serializer (tanpa dependensi JAR eksternal)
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
            p++; // '{'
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
                Object val = parseValue();
                map.put(key, val);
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
            p++; // '['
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
