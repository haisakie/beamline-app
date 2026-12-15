package app.beamline.android

import android.app.Application
import android.content.Context
import android.content.SharedPreferences

class BeamlineApp : Application() {
    override fun onCreate() {
        super.onCreate()
        instance = this
    }

    companion object {
        lateinit var instance: BeamlineApp
            private set
        val prefs: SharedPreferences
            get() = instance.getSharedPreferences("beamline", Context.MODE_PRIVATE)
    }
}
