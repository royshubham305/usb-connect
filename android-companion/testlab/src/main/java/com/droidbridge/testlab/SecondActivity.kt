package com.droidbridge.testlab

import android.app.Activity
import android.os.Bundle
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView

/**
 * Second screen for lifecycle proof. Opening and closing it should produce
 * LIFECYCLE events for both screens plus app foreground stays on.
 */
class SecondActivity : Activity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(40, 40, 40, 40)
        }
        root.addView(TextView(this).apply {
            text = "Second screen"
            textSize = 24f
        })
        root.addView(TextView(this).apply {
            text = "Close this screen and check the LIFECYCLE events on the main screen."
            textSize = 15f
            setPadding(0, 12, 0, 20)
        })
        root.addView(Button(this).apply {
            text = "Close second screen"
            setOnClickListener { finish() }
        })
        setContentView(root)
    }
}
