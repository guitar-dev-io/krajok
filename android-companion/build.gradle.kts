plugins {
    id("com.android.application") version "9.3.1" apply false
    // AGP 9 compiles Kotlin itself; this only says which Kotlin (the one Kajok shares with other projects on the Mac)
    id("org.jetbrains.kotlin.android") version "2.4.20" apply false
}
