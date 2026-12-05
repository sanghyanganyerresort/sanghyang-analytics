# Panduan Dual Boot (Windows <-> Ubuntu) untuk Mengaktifkan VHP Cloud Read-Only

Laptop ini terdeteksi dual boot dengan tata letak partisi:
- **Partisi Windows (`C:\`)**: `/dev/nvme0n1p4` (225 GB NTFS)
- **Partisi Ubuntu (`/`)**: `/dev/nvme0n1p5` (250 GB ext4)

Seluruh langkah di bawah ini bersifat **100% BACA-SAJA** terhadap sistem Windows, `C:\OpenEdge`, `C:\e1-vhp`, dan server VHP Cloud `54.151.254.231:3101`.

---

## Opsi A (Paling Cepat — Tanpa Reboot ke Windows)

Jika instalasi `C:\OpenEdge` sudah terpasang di Windows pada laptop dual boot ini, jalankan langsung di terminal Ubuntu:

```bash
chmod +x /home/user/Documents/e1-vhp/vhp-linux/scripts/import-openedge-from-windows-ntfs.sh
/home/user/Documents/e1-vhp/vhp-linux/scripts/import-openedge-from-windows-ntfs.sh /dev/nvme0n1p4
```

Skrip ini otomatis memasang `/dev/nvme0n1p4` secara **baca-saja (`-o ro`)**, menyalin `o4glrt.jar` beserta JAR pendukung dari `C:\OpenEdge\java\` ke `/home/user/Documents/e1-vhp/vhp-linux/runtime/openedge/`, lalu melepas mount kembali.

> Jika mount gagal dengan pesan *hibernated / unsafe state*, berarti Windows terakhir dimatikan dengan *Fast Startup*. Masuk ke Windows sebentar lalu pilih **Restart** (bukan *Shutdown*), atau lanjut ke **Opsi B**.

---

## Opsi B (Langkah Detail di Windows — Jika Harus Masuk Windows / Ambil dari PC Windows `TIMUNEMAS`)

### Berkas skrip yang dibawa ke Windows (cukup 2 berkas ini saja)
Jika mengambil dari PC Windows lain (misalnya `TIMUNEMAS`) atau lewat USB, salin dua berkas berikut dari Ubuntu ke flashdisk:
1. `/home/user/Documents/e1-vhp/vhp-linux/scripts/copy-openedge-jars-from-windows.ps1`
2. `/home/user/Documents/e1-vhp/vhp-linux/scripts/copy-openedge-jars-from-windows.bat`

### Langkah di Windows
1. **Pastikan lokasi OpenEdge & uji login VHP asli sekali saja**:
   - Cek apakah folder `C:\OpenEdge` (atau `C:\Progress\OpenEdge`) ada di PC Windows tersebut.
   - Jika e1-VHP Windows (`VHP Live Cloud`) terpasang di situ, pastikan akun VHP Anda memang bisa login normal ke server Sanghyang (`54.151.254.231:3101`). Catat **User Initials (2 huruf)**, **Username**, dan **Password** Anda (ingat saja; jangan tulis password di berkas teks biasa).
2. **Jalankan skrip penyalin baca-saja**:
   - Klik dua kali `copy-openedge-jars-from-windows.bat` (tidak perlu ubah pengaturan PowerShell).
   - Atau jalankan langsung lewat PowerShell jika tidak membawa berkas `.bat`:
     ```powershell
     powershell -NoProfile -ExecutionPolicy Bypass -File .\copy-openedge-jars-from-windows.ps1
     ```
   - Skrip otomatis mencari `C:\OpenEdge` (atau `C:\Progress\OpenEdge`), menyalin **baca-saja** `o4glrt.jar`, `progress.jar`, `messages.jar`, `pool.jar`, `certj.jar`, `cryptoj.jar`, `sslj.jar`, `java\ext\*.jar`, `version`, dan `certs\` ke folder **`C:\vhp-openedge-export\`**, serta membuat laporan **`C:\vhp-openedge-export\openedge-inventory.txt`**.
3. **Cek hasil di layar PowerShell**:
   - Jika tertulis **`SUKSES! ... (termasuk o4glrt.jar)`** -> semua JAR resmi sudah lengkap di `C:\vhp-openedge-export\jars\`.
   - Jika muncul peringatan **`o4glrt.jar TIDAK DITEMUKAN`** -> tetap bawa seluruh isi folder `C:\vhp-openedge-export\` (termasuk `openedge-inventory.txt`) ke Ubuntu agar kita bisa lihat versi dan komponen OpenEdge apa yang terpasang di Windows tersebut.
4. **Kembali ke Ubuntu (Penting untuk Dual Boot)**:
   - Di laptop dual boot ini: pilih menu **Restart** (JANGAN *Shutdown* agar Windows tidak mengunci partisi NTFS dengan *Fast Startup*), lalu pilih **Ubuntu** di menu GRUB.
   - Jika mengambil dari PC Windows terpisah (`TIMUNEMAS`): salin folder `C:\vhp-openedge-export` ke flashdisk lalu colok ke laptop Ubuntu.

---

## Langkah Akhir di Ubuntu

1. **Pindahkan JAR ke `vhp-linux/runtime/openedge/`**:
   - Jika hasil ada di `C:\vhp-openedge-export` pada laptop dual boot ini, cukup jalankan:
     ```bash
     /home/user/Documents/e1-vhp/vhp-linux/scripts/import-openedge-from-windows-ntfs.sh /dev/nvme0n1p4
     ```
   - Jika dari flashdisk:
     ```bash
     cp /media/user/<NAMA_USB>/vhp-openedge-export/jars/*.jar /home/user/Documents/e1-vhp/vhp-linux/runtime/openedge/
     ```
2. **Isi akun VHP Anda di `/home/user/Documents/e1-vhp/.env`**:
   ```ini
   VHP_CLOUD_USERNAME=<username_vhp_anda>
   VHP_CLOUD_PASSWORD=<password_vhp_anda>
   ```
3. **Jalankan VHP versi Ubuntu dan uji koneksi Cloud Read-Only**:
   ```bash
   cd /home/user/Documents/e1-vhp/vhp-linux
   ./run-vhp-linux.sh
   ```
   Buka `http://127.0.0.1:8090` (tab **Data Owner & API v1**) lalu klik **Uji Koneksi Cloud**, atau lewat terminal:
   ```bash
   curl -sS http://127.0.0.1:8090/api/v1/cloud/status | python3 -m json.tool
   curl -sS -X POST http://127.0.0.1:8090/api/v1/cloud/test | python3 -m json.tool
   ```
   Jika hasil uji pertama menunjukkan `o4glrt.jar` versi OpenEdge 10.2B membutuhkan Java 8 (mis. galat kelas `javax.xml` atau SSL lawas di OpenJDK 17), kita cukup memasang `openjdk-8-jre-headless` di Ubuntu dan mengarahkannya tanpa perlu reboot ke Windows lagi.
