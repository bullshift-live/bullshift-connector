param(
    [Parameter(Mandatory, Position = 0)]
    [string] $OutputDirectory,
    [Parameter(Position = 1)]
    [string] $SourceDirectory
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$destinations = @($OutputDirectory)
if ($SourceDirectory) {
    $destinations += $SourceDirectory
}
foreach ($directory in $destinations) {
    if (![IO.Path]::IsPathFullyQualified($directory)) {
        throw "Expected an absolute directory path: $directory"
    }
    if ((Test-Path -LiteralPath $directory -PathType Leaf) -or
        ((Test-Path -LiteralPath $directory) -and (Get-ChildItem -LiteralPath $directory -Force))) {
        throw "Expected an empty or nonexistent directory: $directory"
    }
}
if ($SourceDirectory) {
    $runtimePath = [IO.Path]::GetFullPath($OutputDirectory).TrimEnd('\') + '\'
    $sourcePath = [IO.Path]::GetFullPath($SourceDirectory).TrimEnd('\') + '\'
    if ($runtimePath.StartsWith($sourcePath, [StringComparison]::OrdinalIgnoreCase) -or
        $sourcePath.StartsWith($runtimePath, [StringComparison]::OrdinalIgnoreCase)) {
        throw 'Runtime and source output directories must be separate.'
    }
}

# MSYS2 UCRT x64 packages and recursive PE imports for the Desktop guest.
# Format: package SHA256 corresponding-source-archive installed-paths
$lock = @'
mingw-w64-ucrt-x86_64-aom-3.15.3-1-any.pkg.tar.zst 0fcdc93058a9b937e4f4faa0d6b03aa901c2ef568f5bb68ed88bd9c05a7a33f7 mingw-w64-aom-3.15.3-1.src.tar.zst bin/libaom.dll,share/licenses/aom/
mingw-w64-ucrt-x86_64-atk-2.62.2-1-any.pkg.tar.zst 8f4ff29e1289e50c39a3bc68e4419634ab67f96d17d45a8870b86c4e6e69a3df mingw-w64-at-spi2-core-2.62.2-1.src.tar.zst bin/libatk-1.0-0.dll,share/licenses/at-spi2-core/
mingw-w64-ucrt-x86_64-brotli-1.2.1-2-any.pkg.tar.zst bbb3902c8d814bb32e8dee71859ec8742f74ed94ef3e8d2da23518caf329e168 mingw-w64-brotli-1.2.1-2.src.tar.zst bin/libbrotlicommon.dll,bin/libbrotlidec.dll,bin/libbrotlienc.dll,share/licenses/brotli/
mingw-w64-ucrt-x86_64-bzip2-1.0.8-4-any.pkg.tar.zst f03a2174034ddd2d96cecd34f617c5f8e2ef86c812b8d2bb3b8875257f2c8bfa mingw-w64-bzip2-1.0.8-4.src.tar.zst bin/libbz2-1.dll,share/licenses/bzip2/
mingw-w64-ucrt-x86_64-cairo-1.18.6-2-any.pkg.tar.zst 021c0a4d1df463d08d0cac170818a7cbaccaa5b09ac6edc7948e461cb5a46e85 mingw-w64-cairo-1.18.6-2.src.tar.zst bin/libcairo-2.dll,bin/libcairo-gobject-2.dll,share/licenses/cairo/
mingw-w64-ucrt-x86_64-capstone-5.0.9-1-any.pkg.tar.zst be5f6ef080c1ccc64f96572e52e9f025bf95d826e58de34775b443ce80edd079 mingw-w64-capstone-5.0.9-1.src.tar.zst bin/libcapstone.dll,share/licenses/capstone/
mingw-w64-ucrt-x86_64-curl-winssl-8.24.0-1-any.pkg.tar.zst 106c46e4aef6c2f5e9b3bd21fd2e48ad5c1bce0cfb77b6cd8c4987cfb9e50d1b mingw-w64-curl-8.24.0-1.src.tar.zst bin/libcurl-4.dll,share/licenses/curl/
mingw-w64-ucrt-x86_64-cyrus-sasl-2.1.28-9-any.pkg.tar.zst b5e35130f4cd60b2ab5167a32cc6581a232bb01d2ab657415369e6139cf171d0 mingw-w64-cyrus-sasl-2.1.28-9.src.tar.zst bin/libsasl2-3.dll,share/licenses/cyrus-sasl/
mingw-w64-ucrt-x86_64-dav1d-1.5.5-1-any.pkg.tar.zst 9c52b6d0beb6f1b82107be11d7f98be5b8132b00c787949eba59d5cddc415b84 mingw-w64-dav1d-1.5.5-1.src.tar.zst bin/libdav1d-7.dll,share/licenses/dav1d/
mingw-w64-ucrt-x86_64-db-6.2.32-1-any.pkg.tar.zst cccbf189bcbe893f340d624ada7ee0c6267729a48aae0f840eb3e3c0f02ef787 mingw-w64-db-6.2.32-1.src.tar.zst bin/libdb-6.2.dll,share/licenses/db/
mingw-w64-ucrt-x86_64-dtc-1.8.1-2-any.pkg.tar.zst c9d5295c3c84c98639716efdbce62413b6a44d1e637e8712737d32629e2a0ff3 mingw-w64-dtc-1.8.1-2.src.tar.zst bin/libfdt-1.dll,share/licenses/dtc/
mingw-w64-ucrt-x86_64-expat-2.11.0-1-any.pkg.tar.zst 7bdbb4069fa5540252e03dd91e4914278d1f3735514da7adf45396fba071e7a7 mingw-w64-expat-2.11.0-1.src.tar.zst bin/libexpat-1.dll,share/licenses/expat/
mingw-w64-ucrt-x86_64-fontconfig-2.18.4-1-any.pkg.tar.zst 27e97626d0c9198f4967a8256c98f3ed4f46ec82956dc671cbc2c1de631e45de mingw-w64-fontconfig-2.18.4-1.src.tar.zst bin/libfontconfig-1.dll,share/licenses/fontconfig/
mingw-w64-ucrt-x86_64-freetype-2.15.0-1-any.pkg.tar.zst a9a691f71d1a553099c54ca666e611abfb2b4ff08dae24f2a5af72e22a7e5feb mingw-w64-freetype-2.15.0-1.src.tar.zst bin/libfreetype-6.dll,share/licenses/freetype/
mingw-w64-ucrt-x86_64-fribidi-1.0.18-1-any.pkg.tar.zst 4837d3626349c617aaa2db3d116f9b7ea208b11644f507a6a83eab36bb3ac920 mingw-w64-fribidi-1.0.18-1.src.tar.zst bin/libfribidi-0.dll,share/licenses/fribidi/
mingw-w64-ucrt-x86_64-gdk-pixbuf2-2.44.8-1-any.pkg.tar.zst aacfe4bdf635b1ad5bd50ffe9b106f9256e5aee567aec37d4fabe142a0353419 mingw-w64-gdk-pixbuf2-2.44.8-1.src.tar.zst bin/libgdk_pixbuf-2.0-0.dll,share/licenses/gdk-pixbuf2/
mingw-w64-ucrt-x86_64-gettext-runtime-1.0-1-any.pkg.tar.zst ba693dda4ac375af76ce481ff3a6e7481286546cc7dc6d56c7021dae34084157 mingw-w64-gettext-1.0-1.src.tar.zst bin/libintl-8.dll,share/licenses/gettext-runtime/
mingw-w64-ucrt-x86_64-glib2-2.90.2-2-any.pkg.tar.zst a14bb884f790219db1210b2d259b96c354327ce2b9ac0794f179e23885237629 mingw-w64-glib2-2.90.2-2.src.tar.zst bin/libgio-2.0-0.dll,bin/libglib-2.0-0.dll,bin/libgmodule-2.0-0.dll,bin/libgobject-2.0-0.dll,share/licenses/glib2/
mingw-w64-ucrt-x86_64-gmp-6.3.0-3-any.pkg.tar.zst c9b9a57e997e450ce420adc8878aac8a5625b918f40eba399a38b0d2cbc5aa91 mingw-w64-gmp-6.3.0-3.src.tar.zst bin/libgmp-10.dll
mingw-w64-ucrt-x86_64-gnutls-3.8.14-1-any.pkg.tar.zst 830c3dad6434b2a68a13178474761df8e417f53c43e0101fe110057246240460 mingw-w64-gnutls-3.8.14-1.src.tar.zst bin/libgnutls-30.dll
mingw-w64-ucrt-x86_64-graphite2-1.3.15-1-any.pkg.tar.zst 34ca1f88bff10ef182a6b1c8e5622d5029f13b05748e361af13b552b422ea849 mingw-w64-graphite2-1.3.15-1.src.tar.zst bin/libgraphite2.dll,share/licenses/graphite2/
mingw-w64-ucrt-x86_64-gst-plugins-base-1.28.10-1-any.pkg.tar.zst 252480d6f427f8ab8029496f1361d3634d27f48aa3c6228a7ea9dc8f0ed48a1e mingw-w64-gst-plugins-base-1.28.10-1.src.tar.zst bin/libgstapp-1.0-0.dll
mingw-w64-ucrt-x86_64-gstreamer-1.28.10-1-any.pkg.tar.zst 59ad2550d7fd74bac92d05575e65cfbb214775dd6ef0900110ed80ba65fb7e6f mingw-w64-gstreamer-1.28.10-1.src.tar.zst bin/libgstbase-1.0-0.dll,bin/libgstreamer-1.0-0.dll
mingw-w64-ucrt-x86_64-gtk3-3.24.52-1-any.pkg.tar.zst 1cdcac269932b5ac613ae6df0c097c8593029ef5d8651e7471ab252922dc8e97 mingw-w64-gtk3-3.24.52-1.src.tar.zst bin/libgdk-3-0.dll,bin/libgtk-3-0.dll,share/licenses/gtk3/
mingw-w64-ucrt-x86_64-harfbuzz-15.2.0-2-any.pkg.tar.zst 70fc614d535313c5b5476b79f3febf8486172b8e3cb99ef42f0f8cb9aa4642a1 mingw-w64-harfbuzz-15.2.0-2.src.tar.zst bin/libharfbuzz-0.dll,share/licenses/harfbuzz/
mingw-w64-ucrt-x86_64-highway-1.4.0-3-any.pkg.tar.zst 4d2ed7c528c2323e1bf05921963181412b7a33eee1cde798fdd7e613f59b2ab3 mingw-w64-highway-1.4.0-3.src.tar.zst bin/libhwy.dll,share/licenses/highway/
mingw-w64-ucrt-x86_64-jack2-1.9.22-4-any.pkg.tar.zst 377ad979254104c52bde75a8ccdcf973991479371d6fd4bae7ee9008a7f80554 mingw-w64-jack2-1.9.22-4.src.tar.zst bin/libjack64.dll,share/licenses/jack2/
mingw-w64-ucrt-x86_64-jbigkit-2.2-1-any.pkg.tar.zst 19cca297cc393036972d6cef1c42e63271241a3334df4e573c980f05b2a825ad mingw-w64-jbigkit-2.2-1.src.tar.zst bin/libjbig-0.dll,share/licenses/jbigkit/
mingw-w64-ucrt-x86_64-lcms2-2.20-1-any.pkg.tar.zst 4e1d12047e72c63832f2b50c2fc87c7ec9d2e5a8bd40ce6e820ccbeedf2e7b8f mingw-w64-lcms2-2.20-1.src.tar.zst bin/liblcms2-2.dll,share/licenses/lcms2/
mingw-w64-ucrt-x86_64-lerc-4.3.1-1-any.pkg.tar.zst 80336f65b73bf6eaa3e84581dc1ddfce8b6bdba2f53031c128bb764501bf9ed0 mingw-w64-lerc-4.3.1-1.src.tar.zst bin/libLerc.dll,share/licenses/lerc/
mingw-w64-ucrt-x86_64-libavif-1.4.2-2-any.pkg.tar.zst 61c5a3c3c24905a4d4b726c209a19660b7e69bb7d91ffdd5ac4aa501f26aa2b3 mingw-w64-libavif-1.4.2-2.src.tar.zst bin/libavif-16.dll,share/licenses/libavif/
mingw-w64-ucrt-x86_64-libcacard-2.8.2-1-any.pkg.tar.zst e8e6fa9972ebc85bea5186d4877152881635f1e5f4f2a225d87f2f0e0fc07f35 mingw-w64-libcacard-2.8.2-1.src.tar.zst bin/libcacard-0.dll,share/licenses/libcacard/
mingw-w64-ucrt-x86_64-libdatrie-0.2.14-1-any.pkg.tar.zst ea92777801ad325278193a362967540752ae37035016df2f6bcee2d89928a195 mingw-w64-libdatrie-0.2.14-1.src.tar.zst bin/libdatrie-1.dll,share/licenses/libdatrie/
mingw-w64-ucrt-x86_64-libdeflate-1.27-1-any.pkg.tar.zst eb22af2c0fa5c4873073fbc5f3741cc153a494d9e39fbadf33f0d8983f69bbe4 mingw-w64-libdeflate-1.27-1.src.tar.zst bin/libdeflate.dll,share/licenses/libdeflate/
mingw-w64-ucrt-x86_64-libepoxy-1.5.10-7-any.pkg.tar.zst c6c6994e8ec49071f06cc1fae475406bdf17603d4687ad0bcac2e11078cfd7c8 mingw-w64-libepoxy-1.5.10-7.src.tar.zst bin/libepoxy-0.dll,share/licenses/libepoxy/
mingw-w64-ucrt-x86_64-libffi-3.8.3-1-any.pkg.tar.zst b34142533d04a900377450afd19f634a520cb2bd22d44ab42bdd6de4c35191f5 mingw-w64-libffi-3.8.3-1.src.tar.zst bin/libffi-8.dll,share/licenses/libffi/
mingw-w64-ucrt-x86_64-libgcc-16.2.0-7-any.pkg.tar.zst bc0ae31c582e0847964b4c8c4b55bb2404a9b7ddce7ebf0b176b6693b76e0c62 mingw-w64-gcc-16.2.0-7.src.tar.zst bin/libgcc_s_seh-1.dll,share/licenses/libgcc/
mingw-w64-ucrt-x86_64-libiconv-1.19.1-1-any.pkg.tar.zst 8a45dc317a285a036bddd79e01505d67b79e44ff49fc3f6e7177a5ea98d098cf mingw-w64-libiconv-1.19.1-1.src.tar.zst bin/libiconv-2.dll,share/licenses/libiconv/
mingw-w64-ucrt-x86_64-libidn2-2.3.8-5-any.pkg.tar.zst 64d0be239a20c841919f5f3d085c77cb9c631e4ecbfcfb14ba7ca668b5026ebc mingw-w64-libidn2-2.3.8-5.src.tar.zst bin/libidn2-0.dll
mingw-w64-ucrt-x86_64-libjpeg-turbo-3.2.1-1-any.pkg.tar.zst 8eed77c1e0d6de7f8822687f7b1dfa32cda09394806ef67b23399e63de1a92a6 mingw-w64-libjpeg-turbo-3.2.1-1.src.tar.zst bin/libjpeg-8.dll,share/licenses/libjpeg-turbo/
mingw-w64-ucrt-x86_64-libjxl-0.13.0-1-any.pkg.tar.zst 85c7c2d81b153a3219072cca8a9fd331a0829a8ecc15b891df995460d4e4ffee mingw-w64-libjxl-0.13.0-1.src.tar.zst bin/libjxl.dll,bin/libjxl_cms.dll,share/licenses/libjxl/
mingw-w64-ucrt-x86_64-libnfs-6.0.2-1-any.pkg.tar.zst 16c1af952b68bc1ace8443fb1fae3dd6031cc07f6e1fa4064ecde9b288671a37 mingw-w64-libnfs-6.0.2-1.src.tar.zst bin/libnfs-16.dll,share/licenses/libnfs/
mingw-w64-ucrt-x86_64-libpng-1.6.59-2-any.pkg.tar.zst 6cc296f5029220e1a226c4bc50294212b20ab8fcabeb00b5a002667f4a882edc mingw-w64-libpng-1.6.59-2.src.tar.zst bin/libpng16-16.dll,share/licenses/libpng/
mingw-w64-ucrt-x86_64-libpsl-0.23.3-1-any.pkg.tar.zst 3e7ff095afb0443626e3b8496d78431429675c6af683c3610268a92600ad5b22 mingw-w64-libpsl-0.23.3-1.src.tar.zst bin/libpsl-5.dll,share/licenses/libpsl/
mingw-w64-ucrt-x86_64-libslirp-4.9.8-1-any.pkg.tar.zst 1906b33c885e1bf8c567310b9650c58884e139d5f032ca8adffa3629ca7b9c28 mingw-w64-libslirp-4.9.8-1.src.tar.zst bin/libslirp-0.dll,share/licenses/libslirp/
mingw-w64-ucrt-x86_64-libssh-0.12.2-2-any.pkg.tar.zst 94792281ae1291582ad84e39a6c67eae1982ba8e46012af6ddaeeb4f67bf2e0e mingw-w64-libssh-0.12.2-2.src.tar.zst bin/libssh.dll
mingw-w64-ucrt-x86_64-libssh2-wincng-1.11.1-4-any.pkg.tar.zst 6d0a2fd0c4364cd5fd6a5c033c0387995ccffbf0b5a71ea9db23404b90883d0a mingw-w64-libssh2-1.11.1-4.src.tar.zst bin/libssh2-1.dll,share/licenses/libssh2/
mingw-w64-ucrt-x86_64-libstdc++-16.2.0-7-any.pkg.tar.zst 4dd4b216b0e92ffa160127dd50620372609e98cb219ff1c5dcb9b3fbfe153253 mingw-w64-gcc-16.2.0-7.src.tar.zst bin/libstdc++-6.dll,share/licenses/libstdc++/
mingw-w64-ucrt-x86_64-libsystre-1.0.2-3-any.pkg.tar.zst 62f564b1395d4862db1599b77f6588c32de5c80936845751cf369b31eee1560b mingw-w64-libsystre-1.0.2-3.src.tar.zst bin/libsystre-0.dll,share/licenses/libsystre/
mingw-w64-ucrt-x86_64-libtasn1-4.21.0-2-any.pkg.tar.zst 3aebc3458de49f6c8bc22aabcc9f8eddec643d8d01bd56f683aa1074b0998f6f mingw-w64-libtasn1-4.21.0-2.src.tar.zst bin/libtasn1-6.dll,share/licenses/libtasn1/
mingw-w64-ucrt-x86_64-libthai-0.1.30-1-any.pkg.tar.zst c90ebbca3e7b4c34f4b3ffa501ba8d00cdaf6340cff7db3c46d79d5e01ef207c mingw-w64-libthai-0.1.30-1.src.tar.zst bin/libthai-0.dll,share/licenses/libthai/
mingw-w64-ucrt-x86_64-libtiff-4.7.2-2-any.pkg.tar.zst 258e08a91e6b1703d41730ffe6080c2a40968fe90896b45716c1b41042775076 mingw-w64-libtiff-4.7.2-2.src.tar.zst bin/libtiff-6.dll,share/licenses/libtiff/
mingw-w64-ucrt-x86_64-libtre-0.9.0-2-any.pkg.tar.zst d50f22545c50d7c0cd584474bba83f0c7a2cd8aab1aed1ad6c1f9c6452f3c4fc mingw-w64-libtre-0.9.0-2.src.tar.zst bin/libtre-5.dll,share/licenses/libtre/
mingw-w64-ucrt-x86_64-libunistring-1.5-1-any.pkg.tar.zst 4e95c884bba699a77973645ea39a106708c68011e40d793088a72e58ebbc25f5 mingw-w64-libunistring-1.5-1.src.tar.zst bin/libunistring-5.dll,share/licenses/libunistring/
mingw-w64-ucrt-x86_64-libusb-1.0.30-1-any.pkg.tar.zst 20106e6ff31b4581bb111b28a68b6b79a50dc3e5fc3033944e1c4b3ff8cd812e mingw-w64-libusb-1.0.30-1.src.tar.zst bin/libusb-1.0.dll,share/licenses/libusb/
mingw-w64-ucrt-x86_64-libwebp-1.6.0-1-any.pkg.tar.zst 34ff8396c403d484c8777ad49ad0fc06dfb94fadf6f14bcf84d50c45bc6fd17e mingw-w64-libwebp-1.6.0-1.src.tar.zst bin/libsharpyuv-0.dll,bin/libwebp-7.dll,bin/libwebpdemux-2.dll,share/licenses/libwebp/
mingw-w64-ucrt-x86_64-libwinpthread-14.0.0.r777.g38da246f8-2-any.pkg.tar.zst 521ff237e112e56378d0a29457e88dabdccc1d8d1718d26cd813ab22e25ea875 mingw-w64-winpthreads-14.0.0.r777.g38da246f8-2.src.tar.zst bin/libwinpthread-1.dll,share/licenses/libwinpthread/
mingw-w64-ucrt-x86_64-libyuv-1924.r2921.644251f25-2-any.pkg.tar.zst 3016e0f97bf38313bb336447739f636c8622fc0ca2236fe48e3f6cd662ef56cb mingw-w64-libyuv-1924.r2921.644251f25-2.src.tar.zst bin/libyuv.dll,share/licenses/libyuv/
mingw-w64-ucrt-x86_64-lz4-1.11.1-3-any.pkg.tar.zst 0ecc9880b20cf7a1d82bf079a1b4272d9093abfa1a40a299cef4dd9bcf364d4e mingw-w64-lz4-1.11.1-3.src.tar.zst bin/liblz4.dll,share/licenses/lz4/
mingw-w64-ucrt-x86_64-lzo2-2.10-3-any.pkg.tar.zst 717c8065996bea51543518a0d3ab46837bf9a990c41886348bd2fa9484ea23f3 mingw-w64-lzo2-2.10-3.src.tar.zst bin/liblzo2-2.dll,share/licenses/lzo2/
mingw-w64-ucrt-x86_64-ncurses-6.6-5-any.pkg.tar.zst 1b06207bdd4fb14f9d227775d29527ffc06bb75d7457a4796e00c6480677c432 mingw-w64-ncurses-6.6-5.src.tar.zst bin/libncursesw6.dll,share/licenses/ncurses/
mingw-w64-ucrt-x86_64-nettle-4.0-1-any.pkg.tar.zst 47b49f1723ef2c75ff3042b6e463910c47cdffa3342e175b6409fb9d630e64ed mingw-w64-nettle-4.0-1.src.tar.zst bin/libhogweed-7.dll,bin/libnettle-9.dll
mingw-w64-ucrt-x86_64-nspr-4.41-1-any.pkg.tar.zst c76f402993da9ea0650290cee289bc38e55b2edefb2a9f01fa71696bf8e917ef mingw-w64-nspr-4.41-1.src.tar.zst bin/libnspr4.dll,bin/libplc4.dll,bin/libplds4.dll,share/licenses/nspr/
mingw-w64-ucrt-x86_64-nss-3.135-1-any.pkg.tar.zst 875a99ac295d7df35838e388e19d15aa9bb7dfc71da6e2bb677377d9188e7dc2 mingw-w64-nss-3.135-1.src.tar.zst bin/nss3.dll,bin/nssutil3.dll,share/licenses/nss/
mingw-w64-ucrt-x86_64-openssl-4.1.1-2-any.pkg.tar.zst 13573870b96706a91d1670f641aaf9828d471105a272f14ef01eba9c9d66dfaf mingw-w64-openssl-4.1.1-2.src.tar.zst bin/libcrypto-4-x64.dll,bin/libssl-4-x64.dll,share/licenses/openssl/
mingw-w64-ucrt-x86_64-opus-1.6.1-2-any.pkg.tar.zst bb114bcf26225f50f874497ebfd6b8224fff2a20bda3f8ee45cd07ce5f02657b mingw-w64-opus-1.6.1-2.src.tar.zst bin/libopus-0.dll,share/licenses/opus/
mingw-w64-ucrt-x86_64-orc-0.4.44-1-any.pkg.tar.zst f333a8207fbec0178e34d6293e412015c7450e3e73dfa1627279cd922f5d622f mingw-w64-orc-0.4.44-1.src.tar.zst bin/liborc-0.4-0.dll,share/licenses/orc/
mingw-w64-ucrt-x86_64-p11-kit-0.26.6-1-any.pkg.tar.zst 837ec9421987bc663bcac1bdc6bb4d3250e1449bc5cc406cdb769d2a89d6df6f mingw-w64-p11-kit-0.26.6-1.src.tar.zst bin/libp11-kit-0.dll
mingw-w64-ucrt-x86_64-pango-1.59.0-1-any.pkg.tar.zst 28358ded1df195f4c9838f4be0de12a5762299709a97c5850b160399899316ed mingw-w64-pango-1.59.0-1.src.tar.zst bin/libpango-1.0-0.dll,bin/libpangocairo-1.0-0.dll,bin/libpangoft2-1.0-0.dll,bin/libpangowin32-1.0-0.dll,share/licenses/pango/
mingw-w64-ucrt-x86_64-pcre2-10.50-2-any.pkg.tar.zst 27d024ddb232d43f899f7f0e858a27606d4948b97b206d9cd1046b0bffc3e9c2 mingw-w64-pcre2-10.50-2.src.tar.zst bin/libpcre2-8-0.dll,share/licenses/pcre2/
mingw-w64-ucrt-x86_64-pixman-0.46.4-3-any.pkg.tar.zst 4c01b986563d2b5f7ad6fcec2d0ec9915d2f242ddac5eacddc19971964241cc5 mingw-w64-pixman-0.46.4-3.src.tar.zst bin/libpixman-1-0.dll,share/licenses/pixman/
mingw-w64-ucrt-x86_64-qemu-11.1.4-1-any.pkg.tar.zst 5762d06e1ffa4eaea4fd2a0a471719f6f3b6fb1103535c3fd919926736d3d271 mingw-w64-qemu-11.1.4-1.src.tar.zst bin/qemu-system-x86_64.exe,share/qemu/bios-256k.bin,share/qemu/efi-virtio.rom,share/qemu/kvmvapic.bin,share/qemu/linuxboot_dma.bin
mingw-w64-ucrt-x86_64-qemu-common-11.1.4-1-any.pkg.tar.zst 962f8ec507c466ef7fb9fc223b8e30d1e282c1903fb6ae4a647958f17757daee mingw-w64-qemu-11.1.4-1.src.tar.zst share/licenses/qemu/
mingw-w64-ucrt-x86_64-rav1e-0.8.1-1-any.pkg.tar.zst 00a03a734f96f66405ad79bae2ffb1c5cf2b050ef90a4ffa508ddbfdb64c0fb1 mingw-w64-rav1e-0.8.1-1.src.tar.zst bin/librav1e.dll,share/licenses/rav1e/
mingw-w64-ucrt-x86_64-sdl2-compat-2.32.76-1-any.pkg.tar.zst 680a43d259d4415856ea6798104d3da511038d34ff52dfafb09119882a4927f0 mingw-w64-sdl2-compat-2.32.76-1.src.tar.zst bin/SDL2.dll,share/licenses/sdl2-compat/
mingw-w64-ucrt-x86_64-sdl2-image-2.8.12-3-any.pkg.tar.zst a1f0fef885b8b30c45796e1cfcfe77ba6778e33b32cbf082bcc41378977c11b1 mingw-w64-sdl2-image-2.8.12-3.src.tar.zst bin/SDL2_image.dll,share/licenses/SDL2_image/
mingw-w64-ucrt-x86_64-snappy-1.3.1-1-any.pkg.tar.zst a4037212ff1e8a4c12af0b7b5443d3abb46ca7e30849a45160db90add74b54c8 mingw-w64-snappy-1.3.1-1.src.tar.zst bin/libsnappy.dll
mingw-w64-ucrt-x86_64-spice-0.16.0-7-any.pkg.tar.zst 35aa202c5862c24fbbbcfe6b824b2fe68790f0b730397189fea2eddcbf11cb0e mingw-w64-spice-0.16.0-7.src.tar.zst bin/libspice-server-1.dll,share/licenses/spice/
mingw-w64-ucrt-x86_64-svt-av1-4.3.1-1-any.pkg.tar.zst ee06ad6b0d5bd4539ed7404fb2adb307e8323e50cb2387d33bb394268945335d mingw-w64-svt-av1-4.3.1-1.src.tar.zst bin/libSvtAv1Enc-4.dll,share/licenses/svt-av1/
mingw-w64-ucrt-x86_64-usbredir-0.15.0-1-any.pkg.tar.zst 4ea6fb15a6902bb86ab0f190789408cffad53ff308eeb70e29dfffe2742ecddf mingw-w64-usbredir-0.15.0-1.src.tar.zst bin/libusbredirparser-1.dll,share/licenses/usbredir/
mingw-w64-ucrt-x86_64-virglrenderer-1.3.0-1-any.pkg.tar.zst a3fa9f88cb49f769bfc1129276ad2a73bcc2f76972e4bb7e6ad32be2c40eaefb mingw-w64-virglrenderer-1.3.0-1.src.tar.zst bin/libvirglrenderer-1.dll,share/licenses/virglrenderer/
mingw-w64-ucrt-x86_64-xz-5.8.5-1-any.pkg.tar.zst 7e4c5483916e2e8419c0804a570ddc1cf1e437f4ec88e245d8c4ebad8e30102d mingw-w64-xz-5.8.5-1.src.tar.zst bin/liblzma-5.dll,share/licenses/xz/
mingw-w64-ucrt-x86_64-zlib-1.4-3-any.pkg.tar.zst 6fdf77245cf360cb487e5494178092fc6108fdc6271f8c058af84cf679be9356 mingw-w64-zlib-1.4-3.src.tar.zst bin/libz-1.dll,bin/zlib1.dll,share/licenses/zlib/
mingw-w64-ucrt-x86_64-zstd-1.6.0-1-any.pkg.tar.zst d3595d9ea9f2f8dc40c497c7386a4a666479833d9b46cc3a4ea8b70cf524e0e5 mingw-w64-zstd-1.6.0-1.src.tar.zst bin/libzstd.dll,share/licenses/zstd/
'@

# License texts supplied only in the matching source archives.
$sourceNotices = @'
mingw-w64-gmp-6.3.0-3.src.tar.zst b6c3b65a1d7139fd143b1bc5dd210e59cf5ec8b846692a044732bddfcfe24770 mingw-w64-gmp/gmp-6.3.0.tar.xz gmp-6.3.0/COPYING,gmp-6.3.0/COPYING.LESSERv3,gmp-6.3.0/COPYINGv3,gmp-6.3.0/COPYINGv2
mingw-w64-gnutls-3.8.14-1.src.tar.zst 2e72998f38e4a41b4e46f8c74dc3129e888a38b5f7dd7fa1d3e96fbbbe62ac94 mingw-w64-gnutls/gnutls-3.8.14.tar.xz gnutls-3.8.14/COPYING,gnutls-3.8.14/COPYING.LESSERv2
mingw-w64-gst-plugins-base-1.28.10-1.src.tar.zst 099060a119766d7c4e0ebc6a3def380f600cb3302794173b43086109bd04bd65 mingw-w64-gst-plugins-base/gst-plugins-base-1.28.10.tar.xz gst-plugins-base-1.28.10/COPYING
mingw-w64-gstreamer-1.28.10-1.src.tar.zst 0212a254be77fec297feb34383577b40cf3bc7365b185feeb37e2c2998f3cc65 mingw-w64-gstreamer/gstreamer-1.28.10.tar.xz gstreamer-1.28.10/COPYING
mingw-w64-libidn2-2.3.8-5.src.tar.zst 0d8c964fc0a203bd982070c736e0fad9ca53db409c95e215b907f8a384d2e3ec mingw-w64-libidn2/libidn2-2.3.8.tar.gz libidn2-2.3.8/COPYING,libidn2-2.3.8/COPYING.LESSERv3,libidn2-2.3.8/COPYING.unicode,libidn2-2.3.8/COPYINGv2
mingw-w64-libssh-0.12.2-2.src.tar.zst e2c0bb2713326729e301333e6203dee061bfae4e36be02e04d774939dcea251a mingw-w64-libssh/libssh-0.12.2.tar.xz libssh-0.12.2/COPYING
mingw-w64-nettle-4.0-1.src.tar.zst 453187e86139bce3c5b94542cc709ead7f523f0fc33ce4cc2b8fe9d5a9719cdd mingw-w64-nettle/nettle-4.0.tar.gz nettle-4.0/COPYING.LESSERv3,nettle-4.0/COPYINGv2,nettle-4.0/COPYINGv3
mingw-w64-p11-kit-0.26.6-1.src.tar.zst 88422fd04de790924798e82133e56dc6731b29d785f4e694b7a086d50f7c6ae2 mingw-w64-p11-kit/p11-kit-0.26.6.tar.xz p11-kit-0.26.6/COPYING
mingw-w64-snappy-1.3.1-1.src.tar.zst fd5151722f18a5ba30758d296c8e6ce0b9429c8f926229ba8e43297643add23e mingw-w64-snappy/snappy-1.3.1.tar.gz snappy-1.3.1/COPYING,snappy-1.3.1/COPYING.notestdata
'@

$mirror = 'https://repo.msys2.org/mingw'
$sourceUrls = [Collections.Generic.HashSet[string]]::new()
$staging = (New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid()))).FullName
$payload = (New-Item -ItemType Directory -Path (Join-Path $staging 'payload')).FullName
function Get-RuntimeArchives([string] $Directory, [string[]] $Urls) {
    Write-Host "Fetching $($Urls.Count) MSYS2 archives"
    & curl.exe -fsSL --parallel --parallel-max 4 --retry 3 --max-time 300 --proto '=https' --remote-name-all --output-dir $Directory @Urls
    if ($LASTEXITCODE -ne 0) { throw 'MSYS2 archive download failed' }
}
$tar = Join-Path $env:SystemRoot 'System32/tar.exe'
try {
    $binaryUrls = $lock -split '\r?\n' | ForEach-Object { "$mirror/ucrt64/" + ($_ -split ' ')[0] }
    Get-RuntimeArchives $staging $binaryUrls
    foreach ($line in ($lock -split '\r?\n')) {
        $package, $checksum, $source, $paths = $line -split ' ', 4
        $archive = Join-Path $staging $package
        if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $checksum) {
            throw "MSYS2 package checksum mismatch: $package"
        }
        $entries = @($paths.Split(',') | ForEach-Object { "ucrt64/$_" })
        & $tar -xf $archive -C $payload @entries
        if ($LASTEXITCODE -ne 0) {
            throw "Could not extract selected paths from $package"
        }
        [void] $sourceUrls.Add("$mirror/sources/$source")
    }

    $runtime = Join-Path $payload 'ucrt64'
    $notices = Join-Path $runtime 'share/licenses'
    $sources = (New-Item -ItemType Directory -Path (Join-Path $staging 'source')).FullName
    $noticeUrls = $sourceNotices -split '\r?\n' | ForEach-Object { "$mirror/sources/" + ($_ -split ' ')[0] }
    $downloads = if ($SourceDirectory) { @($sourceUrls | Sort-Object) } else { $noticeUrls }
    Get-RuntimeArchives $sources $downloads
    Write-Host "Extracting notices"
    foreach ($line in ($sourceNotices -split '\r?\n')) {
        $name, $checksum, $upstream, $paths = $line -split ' ', 4
        $sourceArchive = Join-Path $sources $name
        if ((Get-FileHash -LiteralPath $sourceArchive -Algorithm SHA256).Hash -ne $checksum) {
            throw "MSYS2 source archive checksum mismatch: $name"
        }
        & $tar -xf $sourceArchive -C $staging $upstream
        if ($LASTEXITCODE -ne 0) {
            throw "Could not extract upstream archive from $name"
        }
        $entries = $paths.Split(',')
        & $tar -xf (Join-Path $staging $upstream) -C $notices @entries
        if ($LASTEXITCODE -ne 0) {
            throw "Could not extract license texts from $name"
        }
    }

    $lock | Set-Content -LiteralPath (Join-Path $notices 'msys2-packages.txt')
    $sourceUrls | Sort-Object | Set-Content -LiteralPath (Join-Path $notices 'source-archives.txt')

    Write-Host "Checking QEMU from its own directory without third-party PATH entries"
    $bin = Join-Path $runtime 'bin'
    $info = [Diagnostics.ProcessStartInfo]::new((Join-Path $bin 'qemu-system-x86_64.exe'), '--version')
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.WorkingDirectory = $bin
    $info.Environment.Clear()
    $info.Environment['SystemRoot'] = $env:SystemRoot
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    $process = [Diagnostics.Process]::Start($info)
    try {
        if (!$process.WaitForExit(15000)) {
            Write-Host "QEMU startup timeout: $($process.MainWindowTitle)"
            Add-Type -Namespace Runtime -Name Dialog -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll")]
public static extern System.IntPtr GetWindow(System.IntPtr parent, uint command);
[System.Runtime.InteropServices.DllImport("user32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode)]
public static extern System.IntPtr SendMessage(System.IntPtr window, int msg, int count, System.Text.StringBuilder text);
'@
            $window = $process.MainWindowHandle
            if ($window -ne [IntPtr]::Zero) {
                for ($child = [Runtime.Dialog]::GetWindow($window, 5); $child -ne [IntPtr]::Zero; $child = [Runtime.Dialog]::GetWindow($child, 2)) {
                    $label = [Text.StringBuilder]::new(2048)
                    [void][Runtime.Dialog]::SendMessage($child, 13, $label.Capacity, $label)
                    Write-Host "QEMU: $label"
                }
            }
            $process.Kill()
            Write-Host $process.StandardError.ReadToEnd()
            throw 'QEMU did not respond within 30 seconds.'
        }
        Write-Host $process.StandardOutput.ReadToEnd()
        Write-Host $process.StandardError.ReadToEnd()
        if ($process.ExitCode -ne 0) {
            throw ('QEMU startup failed with exit code 0x{0:X8}' -f $process.ExitCode)
        }
    } finally {
        $process.Dispose()
    }

    if ($SourceDirectory) {
        foreach ($url in ($sourceUrls | Sort-Object)) {
            $name = $url.Split('/')[-1]
            $sourceArchive = Join-Path $sources $name
            & $tar -tf $sourceArchive | Out-Null
            if ($LASTEXITCODE -ne 0) {
                throw "Could not read MSYS2 source archive: $name"
            }
        }
        Copy-Item -LiteralPath $PSCommandPath -Destination $sources
        New-Item -ItemType Directory -Force -Path $SourceDirectory | Out-Null
        Get-ChildItem -LiteralPath $sources | Copy-Item -Recurse -Destination $SourceDirectory
    }
    New-Item -ItemType Directory -Force -Path $OutputDirectory | Out-Null
    Get-ChildItem -LiteralPath $runtime | Copy-Item -Recurse -Destination $OutputDirectory
} finally {
    Remove-Item -LiteralPath $staging -Force -Recurse
}
