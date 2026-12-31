package app.margin.reader.phone

import android.app.Application

class LegacyMigrationApplication : Application() {
    override fun onCreate() {
        super.onCreate()
        LegacyDataMigrator.migrate(this)
    }
}
