<#
.SYNOPSIS
    Menyalin pustaka resmi Progress OpenEdge Java OpenClient (o4glrt.jar dan JAR pendukung)
    secara 100% BACA-SAJA dari PC Windows e1-VHP ke C:\vhp-openedge-export untuk dipakai di Ubuntu.

.DESCRIPTION
    - Tidak mengubah, memindahkan, atau menghapus berkas apa pun di C:\OpenEdge maupun C:\e1-vhp.
    - Otomatis mencari instalasi OpenEdge di %DLC%, C:\OpenEdge, C:\Progress\OpenEdge, C:\DLC, D:\OpenEdge.
    - Menyalin o4glrt.jar, JAR pendukung, berkas version, dan certs (bila ada) serta membuat
      ringkasan openedge-inventory.txt untuk diagnostik di Ubuntu.
#>
param(
    [string]$OpenEdgeDir = "",
    [string]$OutputDir = "C:\vhp-openedge-export"
)

$ErrorActionPreference = "Stop"

# 1. Deteksi otomatis direktori instalasi OpenEdge (100% baca-saja)
$searchRoots = @()
if ($OpenEdgeDir -and $OpenEdgeDir.Trim().Length -gt 0) {
    $searchRoots += $OpenEdgeDir.Trim()
}
if ($env:DLC -and $env:DLC.Trim().Length -gt 0) {
    $searchRoots += $env:DLC.Trim()
}
$searchRoots += @(
    "C:\OpenEdge",
    "C:\Progress\OpenEdge",
    "C:\DLC",
    "D:\OpenEdge",
    "D:\Progress\OpenEdge"
)

$resolvedOE = $null
foreach ($candidate in ($searchRoots | Select-Object -Unique)) {
    if (Test-Path $candidate) {
        $resolvedOE = $candidate
        break
    }
}

if (-not $resolvedOE) {
    Write-Error "Folder instalasi Progress OpenEdge tidak ditemukan (sudah cek: $($searchRoots -join ', ')). Jalankan ulang dengan parameter -OpenEdgeDir <folder_openedge>."
    exit 1
}

Write-Host "Instalasi OpenEdge ditemukan (baca-saja): $resolvedOE"
New-Item -ItemType Directory -Path $OutputDir -Force | Out-Null
$jarsOut = Join-Path $OutputDir "jars"
New-Item -ItemType Directory -Path $jarsOut -Force | Out-Null

# 2. Catat berkas versi OpenEdge jika ada
$versionFile = Join-Path $resolvedOE "version"
$oeVersionText = "(berkas version tidak ditemukan)"
if (Test-Path $versionFile) {
    Copy-Item -Path $versionFile -Destination (Join-Path $OutputDir "openedge-version.txt") -Force
    $oeVersionText = (Get-Content -Path $versionFile -Raw).Trim()
    Write-Host "[OK] Versi OpenEdge: $oeVersionText"
}

# 3. Kumpulkan seluruh berkas JAR relevan secara baca-saja dari java\, java\ext\, o4gl\, dll.
$priorityNames = @(
    "o4glrt.jar",
    "progress.jar",
    "messages.jar",
    "pool.jar",
    "prosp.jar",
    "certj.jar",
    "cryptoj.jar",
    "sslj.jar",
    "osmetrics.jar"
)

$foundJars = @()
foreach ($sub in @("java", "java\ext", "o4gl", "o4gl\java", "bin")) {
    $dir = Join-Path $resolvedOE $sub
    if (Test-Path $dir) {
        $foundJars += Get-ChildItem -Path $dir -Filter "*.jar" -File -ErrorAction SilentlyContinue
    }
}

# Cari rekursif khusus o4glrt.jar bila belum ketemu di subdirektori standar
if (-not ($foundJars | Where-Object { $_.Name -ieq "o4glrt.jar" })) {
    Write-Host "Mencari o4glrt.jar secara rekursif di $resolvedOE ..."
    $extraO4gl = Get-ChildItem -Path $resolvedOE -Filter "o4glrt*.jar" -File -Recurse -ErrorAction SilentlyContinue
    if ($extraO4gl) {
        $foundJars += $extraO4gl
    }
}

$copiedItems = @()
$seenNames = @{}
foreach ($jf in $foundJars) {
    $lowerName = $jf.Name.ToLowerInvariant()
    $isPriority = $priorityNames -contains $lowerName
    $isInJavaExt = $jf.DirectoryName -match "\\java\\ext$"
    $isO4gl = $lowerName -like "*o4gl*" -or $lowerName -like "*open4gl*" -or $lowerName -like "*ubroker*"
    if ($isPriority -or $isInJavaExt -or $isO4gl) {
        if (-not $seenNames.ContainsKey($lowerName)) {
            $dest = Join-Path $jarsOut $jf.Name
            Copy-Item -Path $jf.FullName -Destination $dest -Force
            $hash = (Get-FileHash -Path $dest -Algorithm SHA256).Hash.Substring(0, 16)
            $seenNames[$lowerName] = $true
            $copiedItems += [PSCustomObject]@{
                Name   = $jf.Name
                Size   = $jf.Length
                Sha256 = $hash
                Source = $jf.FullName
            }
            Write-Host "[OK] Disalin baca-saja: $($jf.FullName) ($($jf.Length) bytes)"
        }
    }
}

# 4. Salin folder certs jika tersedia (dibutuhkan apabila AppServer menggunakan SSL)
$certsSrc = Join-Path $resolvedOE "certs"
$certsCount = 0
if (Test-Path $certsSrc) {
    $certsOut = Join-Path $OutputDir "certs"
    New-Item -ItemType Directory -Path $certsOut -Force | Out-Null
    Get-ChildItem -Path $certsSrc -File -ErrorAction SilentlyContinue | ForEach-Object {
        Copy-Item -Path $_.FullName -Destination (Join-Path $certsOut $_.Name) -Force
        $certsCount++
    }
    Write-Host "[OK] Disalin $certsCount berkas sertifikat dari $certsSrc"
}

# 5. Tulis inventaris lengkap (tanpa kredensial/PII) untuk verifikasi di Ubuntu
$hasO4glrt = $seenNames.ContainsKey("o4glrt.jar")
$allJavaJars = @()
$javaRoot = Join-Path $resolvedOE "java"
if (Test-Path $javaRoot) {
    $allJavaJars = Get-ChildItem -Path $javaRoot -Filter "*.jar" -File -Recurse -ErrorAction SilentlyContinue |
        Select-Object -ExpandProperty FullName
}

$invLines = @(
    "=== e1-VHP OpenEdge Export Inventory (Read-Only Copy) ===",
    "Timestamp      : $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')",
    "ComputerName   : $env:COMPUTERNAME",
    "OpenEdgeDir    : $resolvedOE",
    "OpenEdgeVersion: $oeVersionText",
    "OutputDir      : $OutputDir",
    "o4glrt.jar     : $hasO4glrt",
    "CopiedJarsCount: $($copiedItems.Count)",
    "CopiedCerts    : $certsCount",
    "",
    "--- Berkas JAR Disalin ke $jarsOut ---"
)
foreach ($it in $copiedItems) {
    $invLines += "  $($it.Name) | $($it.Size) bytes | sha256=$($it.Sha256) | $($it.Source)"
}
$invLines += ""
$invLines += "--- Seluruh *.jar di $javaRoot ---"
foreach ($p in $allJavaJars) {
    $invLines += "  $p"
}

$invPath = Join-Path $OutputDir "openedge-inventory.txt"
$invLines | Set-Content -Path $invPath -Encoding UTF8

Write-Host ""
Write-Host "Inventaris ditulis ke: $invPath"
if (-not $hasO4glrt) {
    Write-Warning "o4glrt.jar TIDAK DITEMUKAN di $resolvedOE."
    Write-Warning "Artinya instalasi OpenEdge di Windows ini kemungkinan hanya memasang Client Networking minimal tanpa komponen Java Open Client."
    Write-Warning "Tetap kirim/bawa isi $invPath ke Ubuntu agar kita bisa melihat seluruh berkas yang tersedia."
    exit 2
}

Write-Host "SUKSES! $($copiedItems.Count) berkas JAR (termasuk o4glrt.jar) siap dipindahkan ke Ubuntu."
Write-Host "PENTING (Dual Boot): Lakukan RESTART (bukan Shutdown) saat kembali ke Ubuntu agar partisi Windows C: bersih terbaca."
