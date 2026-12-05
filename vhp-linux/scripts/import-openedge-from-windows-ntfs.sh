#!/usr/bin/env bash
# =============================================================================
# Impor BACA-SAJA (read-only) berkas Progress OpenEdge JAR (o4glrt.jar, dll.)
# dari partisi Windows dual-boot (/dev/nvme0n1p4) ke vhp-linux/runtime/openedge/
#
# Keamanan:
# - Partisi Windows di-mount dengan opsi -o ro (READ-ONLY) sehingga mustahil
#   mengubah atau merusak sistem Windows maupun data e1-VHP Windows.
# - Otomatis umount saat skrip selesai (trap EXIT).
# =============================================================================
set -euo pipefail

WIN_PARTITION="${1:-/dev/nvme0n1p4}"
MOUNT_POINT="/mnt/vhp-win-ro"
DEST_DIR="/home/user/Documents/e1-vhp/vhp-linux/runtime/openedge"
DEST_CERTS="${DEST_DIR}/certs"

if [[ ! -b "${WIN_PARTITION}" ]]; then
    echo "[GALAT] Partisi blok tidak ditemukan: ${WIN_PARTITION}" >&2
    echo "Cek partisi NTFS Anda dengan: lsblk -o NAME,SIZE,FSTYPE,LABEL,MOUNTPOINT" >&2
    exit 1
fi

cleanup() {
    if mountpoint -q "${MOUNT_POINT}" 2>/dev/null; then
        sudo umount "${MOUNT_POINT}" || true
    fi
}
trap cleanup EXIT

sudo mkdir -p "${MOUNT_POINT}"
echo "Memasang partisi Windows ${WIN_PARTITION} secara BACA-SAJA ke ${MOUNT_POINT}..."
if ! sudo mount -t ntfs3 -o ro "${WIN_PARTITION}" "${MOUNT_POINT}" 2>/dev/null; then
    echo "[INFO] ntfs3 gagal (mungkin perlu ntfs-3g atau Windows masih hibernate/Fast Startup), mencoba ntfs-3g -o ro..."
    sudo mount -t ntfs-3g -o ro "${WIN_PARTITION}" "${MOUNT_POINT}"
fi

mkdir -p "${DEST_DIR}"
COPIED=0

# Prioritas 1: Hasil ekspor skrip Windows (C:\vhp-openedge-export\jars\)
if [[ -d "${MOUNT_POINT}/vhp-openedge-export/jars" ]]; then
    echo "Menemukan hasil ekspor C:\\vhp-openedge-export\\jars\\"
    for jar in "${MOUNT_POINT}/vhp-openedge-export/jars"/*.jar; do
        [[ -f "${jar}" ]] || continue
        cp -v "${jar}" "${DEST_DIR}/"
        COPIED=$((COPIED + 1))
    done
    if [[ -f "${MOUNT_POINT}/vhp-openedge-export/openedge-inventory.txt" ]]; then
        cp -v "${MOUNT_POINT}/vhp-openedge-export/openedge-inventory.txt" "${DEST_DIR}/"
    fi
    if [[ -d "${MOUNT_POINT}/vhp-openedge-export/certs" ]]; then
        mkdir -p "${DEST_CERTS}"
        cp -v "${MOUNT_POINT}/vhp-openedge-export/certs"/* "${DEST_CERTS}/" 2>/dev/null || true
    fi
else
    # Prioritas 2: Baca langsung dari C:\OpenEdge\java\ (tanpa perlu reboot ke Windows!)
    OE_ROOT=""
    for cand in "${MOUNT_POINT}/OpenEdge" "${MOUNT_POINT}/Progress/OpenEdge" "${MOUNT_POINT}/DLC"; do
        if [[ -d "${cand}" ]]; then
            OE_ROOT="${cand}"
            break
        fi
    done

    if [[ -z "${OE_ROOT}" ]]; then
        echo "[PERHATIAN] Tidak ditemukan C:\\vhp-openedge-export maupun C:\\OpenEdge di ${WIN_PARTITION}." >&2
        echo "Jika C:\\OpenEdge berada di PC Windows hotel (TIMUNEMAS), jalankan copy-openedge-jars-from-windows.bat di PC tersebut lalu salin hasilnya lewat USB ke ${DEST_DIR}." >&2
        exit 2
    fi

    echo "Menemukan instalasi OpenEdge langsung di ${OE_ROOT} (baca-saja)..."
    for name in o4glrt.jar progress.jar messages.jar pool.jar prosp.jar certj.jar cryptoj.jar sslj.jar; do
        for sub in "java" "java/ext" "o4gl" "o4gl/java"; do
            if [[ -f "${OE_ROOT}/${sub}/${name}" ]]; then
                cp -v "${OE_ROOT}/${sub}/${name}" "${DEST_DIR}/"
                COPIED=$((COPIED + 1))
                break
            fi
        done
    done
    if [[ -d "${OE_ROOT}/java/ext" ]]; then
        for jar in "${OE_ROOT}/java/ext"/*.jar; do
            [[ -f "${jar}" ]] || continue
            cp -vn "${jar}" "${DEST_DIR}/" || true
        done
    fi
    if [[ -f "${OE_ROOT}/version" ]]; then
        cp -v "${OE_ROOT}/version" "${DEST_DIR}/openedge-version.txt"
    fi
    if [[ -d "${OE_ROOT}/certs" ]]; then
        mkdir -p "${DEST_CERTS}"
        cp -v "${OE_ROOT}/certs"/* "${DEST_CERTS}/" 2>/dev/null || true
    fi
fi

echo ""
echo "Total berkas JAR disalin: ${COPIED}"
ls -la "${DEST_DIR}"

if [[ ! -f "${DEST_DIR}/o4glrt.jar" ]]; then
    echo "[PERHATIAN] o4glrt.jar belum ditemukan di ${DEST_DIR}." >&2
    exit 3
fi

echo "[OK] o4glrt.jar siap! Langkah berikutnya: isi akun VHP di /home/user/Documents/e1-vhp/.env lalu jalankan ./vhp-linux/run-vhp-linux.sh"
