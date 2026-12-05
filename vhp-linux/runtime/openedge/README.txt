Letakkan berkas resmi Progress OpenEdge Java OpenClient dari PC Windows e1-VHP ke folder ini:
- Wajib: o4glrt.jar (dari C:\OpenEdge\java\o4glrt.jar)
- Opsional pendukung (jika ada di C:\OpenEdge\java\): progress.jar, messages.jar, pool.jar, certj.jar, cryptoj.jar, sslj.jar

Setelah disalin dan akun VHP pemilik diisi di /home/user/Documents/e1-vhp/.env
(VHP_CLOUD_USERINIT / VHP_CLOUD_USERNAME dan VHP_CLOUD_PASSWORD),
uji koneksi baca-saja ke 54.151.254.231:3101 lewat:
  POST http://127.0.0.1:8090/api/v1/cloud/test
