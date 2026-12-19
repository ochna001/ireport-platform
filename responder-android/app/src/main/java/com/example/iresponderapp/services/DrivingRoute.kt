package com.example.iresponderapp.services

import com.example.iresponderapp.BuildConfig
import java.net.HttpURLConnection
import java.net.URL
import kotlin.math.ceil
import org.json.JSONObject

data class DrivingRoute(
    val distanceText: String,
    val durationText: String,
    val durationSeconds: Int,
    val encodedPolyline: String
) {
    companion object {
        fun estimateSeconds(originLat: Double, originLng: Double, destinationLat: Double, destinationLng: Double): Int? {
            val base = BuildConfig.ETA_OSRM_URL.trim().trimEnd('/')
            if (base.isEmpty()) return load(originLat, originLng, destinationLat, destinationLng)?.durationSeconds
            if (URL(base).protocol != "https") return null
            val response = readJson("$base/route/v1/driving/$originLng,$originLat;$destinationLng,$destinationLat?overview=false")
                ?: return null
            if (response.optString("code") != "Ok") return null
            val duration = response.optJSONArray("routes")?.optJSONObject(0)?.optDouble("duration") ?: return null
            return if (duration in 0.0..86400.0) ceil(duration).toInt() else null
        }

        @JvmStatic
        fun load(originLat: Double, originLng: Double, destinationLat: Double, destinationLng: Double): DrivingRoute? {
            val key = BuildConfig.GOOGLE_MAPS_API_KEY
            if (key.isBlank()) return null
            val endpoint = "https://maps.googleapis.com/maps/api/directions/json" +
                "?origin=$originLat,$originLng&destination=$destinationLat,$destinationLng&mode=driving&key=$key"
            val response = readJson(endpoint) ?: return null
            if (response.optString("status") != "OK") return null
            val route = response.getJSONArray("routes").optJSONObject(0) ?: return null
            val leg = route.getJSONArray("legs").optJSONObject(0) ?: return null
            val duration = leg.getJSONObject("duration")
            return DrivingRoute(
                leg.getJSONObject("distance").getString("text"),
                duration.getString("text"),
                duration.getInt("value"),
                route.getJSONObject("overview_polyline").getString("points")
            )
        }

        private fun readJson(endpoint: String): JSONObject? {
            val connection = URL(endpoint).openConnection() as HttpURLConnection
            try {
                connection.connectTimeout = 10_000
                connection.readTimeout = 10_000
                connection.instanceFollowRedirects = false
                connection.setRequestProperty("User-Agent", "iReport-Capstone/${BuildConfig.VERSION_NAME}")
                if (connection.responseCode != HttpURLConnection.HTTP_OK) return null
                return connection.inputStream.bufferedReader().use { JSONObject(it.readText()) }
            } finally {
                connection.disconnect()
            }
        }
    }
}
