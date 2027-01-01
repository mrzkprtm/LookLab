package com.looklab.camera

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

/** Slider definition, exported from the web app's PARAM_GROUPS. */
data class ParamSpec(
    val key: String,
    val label: String,
    val min: Float,
    val max: Float,
    val step: Float,
    val hue: Boolean,
    val videoOnly: Boolean,
)

data class ParamGroup(val title: String, val params: List<ParamSpec>)

data class Preset(
    val id: String,
    val name: String,
    val group: String,
    val description: String,
    val params: Map<String, Float>,
)

/** Look parameters: name -> value, always containing every key of [LookLibrary.neutral]. */
typealias LookParams = Map<String, Float>

/** Shared engine data (neutral values, slider specs, built-in presets) from assets/looklab/looklab.json. */
class LookLibrary(
    val neutral: LookParams,
    val groups: List<ParamGroup>,
    val presets: List<Preset>,
) {
    fun withDefaults(p: Map<String, Float>): LookParams = neutral + p

    /** Blend between neutral and [p] by [strength], like the web app's applyStrength(). */
    fun applyStrength(p: LookParams, strength: Float): LookParams = p.mapValues { (k, v) ->
        when (k) {
            "splitShadowHue", "splitHighlightHue" -> v
            "lutStrength" -> v * strength.coerceAtMost(1f)
            else -> {
                val n = neutral[k] ?: 0f
                n + (v - n) * strength
            }
        }
    }

    fun preset(id: String) = presets.firstOrNull { it.id == id }

    companion object {
        fun load(context: Context): LookLibrary {
            val json = context.assets.open("looklab/looklab.json").bufferedReader().use { it.readText() }
            val root = JSONObject(json)
            val neutral = root.getJSONObject("neutral").toFloatMap()
            val groups = root.getJSONArray("groups").let { arr ->
                (0 until arr.length()).map { i ->
                    val g = arr.getJSONObject(i)
                    val ps = g.getJSONArray("params")
                    ParamGroup(
                        g.getString("title"),
                        (0 until ps.length()).map { j ->
                            val s = ps.getJSONObject(j)
                            ParamSpec(
                                key = s.getString("key"),
                                label = s.getString("label"),
                                min = s.getDouble("min").toFloat(),
                                max = s.getDouble("max").toFloat(),
                                step = s.getDouble("step").toFloat(),
                                hue = s.optBoolean("hue", false),
                                videoOnly = s.optBoolean("videoOnly", false),
                            )
                        },
                    )
                }
            }
            // Your own presets, if scripts/export-android-assets.mjs found any.
            val local = if ("local-presets.json" in context.assets.list("looklab").orEmpty()) {
                val text = context.assets.open("looklab/local-presets.json").bufferedReader().use { it.readText() }
                JSONArray(text).toPresets()
            } else {
                emptyList()
            }
            return LookLibrary(neutral, groups, root.getJSONArray("presets").toPresets() + local)
        }

        private fun JSONArray.toPresets(): List<Preset> = (0 until length()).map { i ->
            val p = getJSONObject(i)
            Preset(
                id = p.getString("id"),
                name = p.getString("name"),
                group = p.getString("group"),
                description = p.optString("description"),
                params = p.getJSONObject("params").toFloatMap(),
            )
        }

        private fun JSONObject.toFloatMap(): Map<String, Float> =
            keys().asSequence().associateWith { getDouble(it).toFloat() }
    }
}
