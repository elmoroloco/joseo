#!/usr/bin/env python3
"""
Sincroniza la carpeta web/ dentro de android/app/src/main/assets/www/ para empaquetar la APK.
"""

import os
import shutil

ROOT = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(ROOT, "web")
DST = os.path.join(ROOT, "android", "app", "src", "main", "assets", "www")


def main():
    if os.path.exists(DST):
        shutil.rmtree(DST)
    os.makedirs(DST, exist_ok=True)

    for dirpath, _, filenames in os.walk(SRC):
        rel_dir = os.path.relpath(dirpath, SRC)
        target_dir = DST if rel_dir == "." else os.path.join(DST, rel_dir)
        os.makedirs(target_dir, exist_ok=True)
        for fname in filenames:
            shutil.copy2(os.path.join(dirpath, fname), os.path.join(target_dir, fname))

    print(f"✅ Assets web sincronizados en: {DST}")


if __name__ == "__main__":
    main()
