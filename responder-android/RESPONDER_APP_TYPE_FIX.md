# Responder App - Add app_type Field

## Files to Update

### 1. SupabaseModels.kt
**Location**: `app/src/main/java/com/example/iresponderapp/supabase/SupabaseModels.kt`

**Change line 228-240** from:
```kotlin
@Serializable
data class PushTokenUpsert(
    @SerialName("token")
    val token: String,
    @SerialName("user_id")
    val userId: String,
    @SerialName("device_id")
    val deviceId: String? = null,
    @SerialName("platform")
    val platform: String = "android",
    @SerialName("updated_at")
    val updatedAt: String
)
```

**To**:
```kotlin
@Serializable
data class PushTokenUpsert(
    @SerialName("token")
    val token: String,
    @SerialName("user_id")
    val userId: String,
    @SerialName("device_id")
    val deviceId: String? = null,
    @SerialName("platform")
    val platform: String = "android",
    @SerialName("app_type")
    val appType: String = "responder",
    @SerialName("updated_at")
    val updatedAt: String
)
```

### 2. Repositories.kt
**Location**: `app/src/main/java/com/example/iresponderapp/supabase/Repositories.kt`

**Change line 1724-1742** from:
```kotlin
override suspend fun storePushToken(token: String, userId: String, deviceId: String?) {
    try {
        client.from("push_tokens")
            .upsert(
                PushTokenUpsert(
                    token = token,
                    userId = userId,
                    deviceId = deviceId,
                    platform = "android",
                    updatedAt = java.time.Instant.now().toString()
                )
            ) {
                onConflict = "token"
            }
        android.util.Log.d("PushTokenRepo", "Successfully stored push token for user: $userId")
    } catch (e: Exception) {
        android.util.Log.e("PushTokenRepo", "Failed to store push token: ${e.message}", e)
        throw e
    }
}
```

**To**:
```kotlin
override suspend fun storePushToken(token: String, userId: String, deviceId: String?) {
    try {
        client.from("push_tokens")
            .upsert(
                PushTokenUpsert(
                    token = token,
                    userId = userId,
                    deviceId = deviceId,
                    platform = "android",
                    appType = "responder",
                    updatedAt = java.time.Instant.now().toString()
                )
            ) {
                onConflict = "token"
            }
        android.util.Log.d("PushTokenRepo", "Successfully stored push token for user: $userId")
    } catch (e: Exception) {
        android.util.Log.e("PushTokenRepo", "Failed to store push token: ${e.message}", e)
        throw e
    }
}
```

## After Making Changes

1. Rebuild the responder app
2. Users who log in will register tokens with `app_type = 'responder'`
3. Push notifications will route to the correct Firebase project
