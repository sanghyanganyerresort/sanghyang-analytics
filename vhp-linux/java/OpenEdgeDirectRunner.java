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
import java.util.regex.Pattern;

/**
 * Eksekutor langsung Progress OpenEdge 10.2B Java OpenClient (BACA-SAJA).
 *
 * Dikompilasi langsung terhadap o4glrt.jar (tanpa refleksi Class.getMethod pada ParamArray)
 * sehingga JVM tidak memuat ProDataGraph / Eclipse EMF EDataGraphImpl yang tidak diperlukan
 * untuk panggilan scalar dan TEMP-TABLE (ResultSet).
 *
 * Pengaman wajib:
 * - Hanya mengizinkan prosedur ^read-[a-z0-9][a-z0-9_-]*bl\.p$ (allowlist keras baca-saja),
 *   termasuk untuk setiap item pada mode batch-read.
 * - Seluruh masukan diterima lewat stdin JSON (nol kredensial di argv).
 */
public final class OpenEdgeDirectRunner {
    private static final Pattern READONLY_PROC_PATTERN = Pattern.compile("^read-[a-z0-9][a-z0-9_-]*bl\\.p$");
    // 6 prosedur berawalan read- yang terbukti melakukan CREATE/ASSIGN/DELETE/EXCLUSIVE-LOCK ke DB Cloud
    // hasil audit biner r-code OpenEdge 10.2B (flag tabel 0x304/0x08000000, seq_texts, opcode DELETE 0x3a / ASSIGN 0x56)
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
    // Cabang case-type baca-saja aman untuk read-gl-acctbl.p (case-type=8 mengeksekusi DELETE gl-acct!)
    private static final Set<Integer> SAFE_GL_ACCT_CASE_TYPES = Collections.unmodifiableSet(
        new HashSet<>(Arrays.asList(1, 2, 3, 4, 5, 6, 7))
    );
    // Prosedur laporan & dump master baca-saja non-read-* terverifikasi audit biner r-code (0 TX, 0 write opcode, 0 INPUT TT).
    // load-h-artikel1bl.p DILARANG KERAS masuk daftar ini karena loose override BL/load-h-artikel1bl.r melakukan DELETE.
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

    static String validateReadOnlyCall(String proc, List<Map<String, Object>> paramsSpec) {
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
        if ("read-gl-acctbl.p".equals(norm)) {
            Integer ct = null;
            if (paramsSpec != null && !paramsSpec.isEmpty()) {
                for (int i = 0; i < paramsSpec.size(); i++) {
                    Map<String, Object> p = paramsSpec.get(i);
                    if (p == null) {
                        continue;
                    }
                    String pname = asString(p.get("name"), "").trim().toLowerCase(Locale.ROOT);
                    if (i == 0 || "case-type".equals(pname)) {
                        try {
                            ct = toInteger(p.get("value"));
                        } catch (NumberFormatException ignored) {
                            ct = null;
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

    @SuppressWarnings("unchecked")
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

            String url = asString(req.get("appserver_url"), "").trim();
            if (url.isEmpty()) {
                emitError("INVALID_REQUEST", "appserver_url wajib diisi.");
                System.exit(2);
                return;
            }
            String sessionModel = asString(req.get("session_model"), "session-free").trim().toLowerCase();
            String runtimeDir = asString(req.get("runtime_dir"), "").trim();
            boolean useSsl = url.toLowerCase().startsWith("appserverdcs://")
                || Boolean.TRUE.equals(req.get("ssl"));

            List<Map<String, Object>> callsToRun = new ArrayList<>();
            boolean isBatch = "batch-read".equals(action);
            if (isBatch) {
                List<Object> rawCalls = (List<Object>) req.get("calls");
                if (rawCalls == null || rawCalls.isEmpty()) {
                    emitError("INVALID_REQUEST", "Kolom calls wajib diisi untuk action=batch-read.");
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
                    String violation = validateReadOnlyCall(p, pSpec);
                    if (violation != null) {
                        emitError("FORBIDDEN_PROCEDURE", violation);
                        System.exit(3);
                        return;
                    }
                    callsToRun.add(callMap);
                }
            } else {
                String proc = asString(req.get("procedure"), "").trim().toLowerCase(Locale.ROOT);
                if ("auth-check".equals(action) && proc.isEmpty()) {
                    proc = "read-bedienerbl.p";
                }
                List<Map<String, Object>> singleParams = (List<Map<String, Object>>) req.get("params");
                String violation = validateReadOnlyCall(proc, singleParams);
                if (violation != null) {
                    emitError("FORBIDDEN_PROCEDURE", violation);
                    System.exit(3);
                    return;
                }
                Map<String, Object> single = new LinkedHashMap<>();
                single.put("procedure", proc);
                single.put("params", singleParams);
                callsToRun.add(single);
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
                        String proc = asString(callMap.get("procedure"), "").trim().toLowerCase();
                        List<Map<String, Object>> paramsSpec = (List<Map<String, Object>>) callMap.get("params");
                        if (paramsSpec == null) {
                            paramsSpec = new ArrayList<>();
                        }
                        Map<String, Object> rowFilter = callMap.get("row_filter") instanceof Map
                            ? (Map<String, Object>) callMap.get("row_filter")
                            : null;
                        Map<String, Object> itemRes = new LinkedHashMap<>();
                        itemRes.put("id", callMap.get("id"));
                        itemRes.put("procedure", proc);
                        try {
                            Map<String, Object> outs = invokeProcedure(appObj, proc, paramsSpec, rowFilter);
                            itemRes.put("ok", true);
                            itemRes.put("outputs", outs);
                        } catch (Throwable ex) {
                            Throwable cause = ex.getCause() != null ? ex.getCause() : ex;
                            String msg = cause.getMessage() != null ? cause.getMessage() : cause.getClass().getSimpleName();
                            itemRes.put("ok", false);
                            itemRes.put("error_code", "OPENEDGE_DIRECT_ERROR");
                            itemRes.put("detail", cause.getClass().getSimpleName() + ": " + msg);
                        }
                        results.add(itemRes);
                    }
                    Map<String, Object> resp = new LinkedHashMap<>();
                    resp.put("ok", true);
                    resp.put("action", action);
                    resp.put("appserver_url", url);
                    resp.put("readonly_enforced", true);
                    resp.put("results", results);
                    System.out.println(toJson(resp));
                } else {
                    Map<String, Object> single = callsToRun.get(0);
                    String proc = asString(single.get("procedure"), "").trim().toLowerCase();
                    List<Map<String, Object>> paramsSpec = (List<Map<String, Object>>) single.get("params");
                    if (paramsSpec == null) {
                        paramsSpec = new ArrayList<>();
                    }
                    Map<String, Object> rowFilter = single.get("row_filter") instanceof Map
                        ? (Map<String, Object>) single.get("row_filter")
                        : null;
                    Map<String, Object> outputs = invokeProcedure(appObj, proc, paramsSpec, rowFilter);
                    Map<String, Object> resp = new LinkedHashMap<>();
                    resp.put("ok", true);
                    resp.put("action", action);
                    resp.put("procedure", proc);
                    resp.put("appserver_url", url);
                    resp.put("readonly_enforced", true);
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
            emitError("OPENEDGE_DIRECT_ERROR", cause.getClass().getSimpleName() + ": " + msg);
            System.exit(1);
        }
    }

    private static Map<String, Object> invokeProcedure(
        OpenAppObject appObj,
        String proc,
        List<Map<String, Object>> paramsSpec,
        Map<String, Object> rowFilter
    ) throws Exception {
        ParamArray paramArray = new ParamArray(paramsSpec.size());
        int[] proTypes = new int[paramsSpec.size()];

        for (int i = 0; i < paramsSpec.size(); i++) {
            Map<String, Object> p = paramsSpec.get(i);
            String modeStr = asString(p.get("mode"), "INPUT").trim().toUpperCase();
            int modeVal = "OUTPUT".equals(modeStr)
                ? ParamArrayMode.OUTPUT
                : ("INPUT-OUTPUT".equals(modeStr) || "INPUT_OUTPUT".equals(modeStr)
                    ? ParamArrayMode.INPUT_OUTPUT
                    : ParamArrayMode.INPUT);
            String typeStr = asString(p.get("type"), "CHARACTER").trim().toUpperCase();
            proTypes[i] = mapProType(typeStr);
            Object val = p.get("value");
            bindParam(paramArray, i, typeStr, modeVal, val, p);
        }

        appObj.runProc(proc, paramArray);

        Map<String, Object> outputs = new LinkedHashMap<>();
        for (int i = 0; i < paramsSpec.size(); i++) {
            Map<String, Object> p = paramsSpec.get(i);
            String modeStr = asString(p.get("mode"), "INPUT").trim().toUpperCase();
            if ("INPUT".equals(modeStr)) {
                continue;
            }
            String name = asString(p.get("name"), "param_" + i);
            Object outVal = paramArray.getOutputParameter(i);
            outputs.put(name, serializeOutputValue(outVal, proTypes[i], rowFilter));
        }
        return outputs;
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
            case "INT": {
                paramArray.addInteger(idx, toInteger(val), modeVal);
                break;
            }
            case "INT64": {
                paramArray.addInt64(idx, toLong(val), modeVal);
                break;
            }
            case "RECID": {
                paramArray.addRecid(idx, toLong(val), modeVal);
                break;
            }
            case "DECIMAL": {
                BigDecimal dval = null;
                if (val != null) {
                    String ds = String.valueOf(val).trim();
                    if (!ds.isEmpty()) {
                        dval = new BigDecimal(ds);
                    }
                }
                paramArray.addDecimal(idx, dval, modeVal);
                break;
            }
            case "LOGICAL":
            case "BOOLEAN": {
                Boolean bval = val == null ? null : Boolean.valueOf(String.valueOf(val));
                paramArray.addLogical(idx, bval, modeVal);
                break;
            }
            case "DATE": {
                paramArray.addDate(idx, parseDateCalendar(val, false, false), modeVal);
                break;
            }
            case "DATETIME": {
                paramArray.addDatetime(idx, parseDateCalendar(val, true, false), modeVal);
                break;
            }
            case "DATETIME-TZ": {
                paramArray.addDatetimeTZ(idx, parseDateCalendar(val, true, true), modeVal);
                break;
            }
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
            case "LONGCHAR": {
                String sval = val == null ? null : String.valueOf(val);
                paramArray.addLongchar(idx, sval, modeVal);
                break;
            }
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
                paramArray.addTable(idx, (ResultSet) null, modeVal, meta);
                break;
            }
            default: {
                String sval = val == null ? null : String.valueOf(val);
                paramArray.addCharacter(idx, sval, modeVal);
                break;
            }
        }
    }

    private static int mapProType(String dtype) {
        String up = dtype.trim().toUpperCase();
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

    @SuppressWarnings("unchecked")
    private static Object serializeOutputValue(Object value, int scalarProType, Map<String, Object> rowFilter) throws Exception {
        if (value == null) {
            return null;
        }
        if (value instanceof ResultSet) {
            ResultSet rs = (ResultSet) value;
            ResultSetMetaData md = rs.getMetaData();
            List<Map<String, Object>> rows = new ArrayList<>();
            Map<String, Integer> intEqFilters = new LinkedHashMap<>();
            Map<String, String> dateFromFilters = new LinkedHashMap<>();
            Map<String, String> dateToFilters = new LinkedHashMap<>();
            if (rowFilter != null) {
                Object rawIntEq = rowFilter.get("int_eq");
                if (rawIntEq instanceof Map) {
                    for (Map.Entry<?, ?> e : ((Map<?, ?>) rawIntEq).entrySet()) {
                        Integer iv = toInteger(e.getValue());
                        if (e.getKey() != null && iv != null) {
                            intEqFilters.put(String.valueOf(e.getKey()).trim().toLowerCase(Locale.ROOT), iv);
                        }
                    }
                }
                Object rawDateFrom = rowFilter.get("date_from");
                if (rawDateFrom instanceof Map) {
                    for (Map.Entry<?, ?> e : ((Map<?, ?>) rawDateFrom).entrySet()) {
                        String dv = asString(e.getValue(), "").trim();
                        if (e.getKey() != null && !dv.isEmpty()) {
                            dateFromFilters.put(String.valueOf(e.getKey()).trim().toLowerCase(Locale.ROOT), dv);
                        }
                    }
                }
                Object rawDateTo = rowFilter.get("date_to");
                if (rawDateTo instanceof Map) {
                    for (Map.Entry<?, ?> e : ((Map<?, ?>) rawDateTo).entrySet()) {
                        String dv = asString(e.getValue(), "").trim();
                        if (e.getKey() != null && !dv.isEmpty()) {
                            dateToFilters.put(String.valueOf(e.getKey()).trim().toLowerCase(Locale.ROOT), dv);
                        }
                    }
                }
            }
            boolean hasFilters = !intEqFilters.isEmpty() || !dateFromFilters.isEmpty() || !dateToFilters.isEmpty();

            if (md instanceof ProResultSetMetaData) {
                ProResultSetMetaData pmd = (ProResultSetMetaData) md;
                int fieldCount = pmd.getFieldCount();
                String[] fnames = new String[fieldCount];
                int[] extents = new int[fieldCount];
                int[] proTypes = new int[fieldCount];
                int[] colStarts = new int[fieldCount];
                Integer[] eqTargets = new Integer[fieldCount];
                String[] dtFroms = new String[fieldCount];
                String[] dtTos = new String[fieldCount];
                int cpos = 1;
                for (int f = 0; f < fieldCount; f++) {
                    fnames[f] = pmd.getFieldName(f + 1);
                    extents[f] = pmd.getFieldExtent(f + 1);
                    proTypes[f] = pmd.getFieldProType(f + 1);
                    colStarts[f] = cpos;
                    cpos += (extents[f] > 0 ? extents[f] : 1);
                    if (hasFilters && extents[f] == 0) {
                        String lk = fnames[f].trim().toLowerCase(Locale.ROOT);
                        eqTargets[f] = intEqFilters.get(lk);
                        dtFroms[f] = dateFromFilters.get(lk);
                        dtTos[f] = dateToFilters.get(lk);
                    }
                }
                Object[] rowVals = new Object[fieldCount];
                while (rs.next()) {
                    boolean keep = true;
                    for (int f = 0; f < fieldCount; f++) {
                        int colIdx = colStarts[f];
                        if (extents[f] > 0) {
                            List<Object> arr = new ArrayList<>(extents[f]);
                            for (int e = 0; e < extents[f]; e++) {
                                arr.add(serializeScalar(rs.getObject(colIdx + e), proTypes[f]));
                            }
                            rowVals[f] = arr;
                        } else {
                            Object rawObj = rs.getObject(colIdx);
                            if (hasFilters) {
                                if (eqTargets[f] != null) {
                                    Integer iv = toInteger(rawObj);
                                    if (iv == null || !iv.equals(eqTargets[f])) {
                                        keep = false;
                                        break;
                                    }
                                }
                                Object serObj = serializeScalar(rawObj, proTypes[f]);
                                if (dtFroms[f] != null || dtTos[f] != null) {
                                    String ds = serObj == null ? "" : String.valueOf(serObj);
                                    if (ds.length() > 10) {
                                        ds = ds.substring(0, 10);
                                    }
                                    if (ds.length() < 10) {
                                        keep = false;
                                        break;
                                    }
                                    if (dtFroms[f] != null && ds.compareTo(dtFroms[f]) < 0) {
                                        keep = false;
                                        break;
                                    }
                                    if (dtTos[f] != null && ds.compareTo(dtTos[f]) > 0) {
                                        keep = false;
                                        break;
                                    }
                                }
                                rowVals[f] = serObj;
                            } else {
                                rowVals[f] = serializeScalar(rawObj, proTypes[f]);
                            }
                        }
                    }
                    if (!keep) {
                        continue;
                    }
                    Map<String, Object> row = new LinkedHashMap<>(fieldCount * 2);
                    for (int f = 0; f < fieldCount; f++) {
                        row.put(fnames[f], rowVals[f]);
                    }
                    rows.add(row);
                }
            } else {
                int cols = md.getColumnCount();
                String[] colNames = new String[cols];
                for (int i = 0; i < cols; i++) {
                    colNames[i] = md.getColumnName(i + 1);
                }
                while (rs.next()) {
                    Map<String, Object> row = new LinkedHashMap<>();
                    for (int i = 0; i < cols; i++) {
                        Object cell = rs.getObject(i + 1);
                        row.put(colNames[i], serializeScalar(cell, Parameter.PRO_CHARACTER));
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
