"""
Head shot of the figure for the chat (static/avatar/head.png).
blender -b tools/avatar/avatar.blend -P tools/avatar/portrait.py -- static/avatar/head.png
"""
import math
import sys

import bpy

out = sys.argv[sys.argv.index("--") + 1]
sc = bpy.context.scene
cam = bpy.data.cameras.new("portrait")
cam.lens = 85
co = bpy.data.objects.new("portrait", cam)
sc.collection.objects.link(co)
# slightly from his left, at eye level
a, d = math.radians(22), 0.98
co.location = (math.sin(a) * d, -0.03 - math.cos(a) * d, 1.71)
co.rotation_euler = (math.radians(89), 0, a)
sc.camera = co
for name, energy, size, angle in (("key", 20, 1.2, -35), ("fill", 9, 2, 60), ("rim", 16, 0.8, 160)):
    light = bpy.data.lights.new(name, "AREA")
    light.energy, light.size = energy, size
    o = bpy.data.objects.new(name, light)
    r = math.radians(angle)
    o.location = (math.sin(r) * 1.6, -math.cos(r) * 1.6, 2.5)
    o.rotation_euler = (math.radians(58), 0, r)
    sc.collection.objects.link(o)
for o in bpy.data.objects:
    if o.type == "ARMATURE":
        o.hide_render = True
for m in bpy.data.materials:  # the file only carries viewport colours
    m.use_nodes = True
    m.node_tree.nodes.clear()
    shader = m.node_tree.nodes.new("ShaderNodeBsdfDiffuse")
    shader.inputs[0].default_value = m.diffuse_color
    m.node_tree.links.new(shader.outputs[0], m.node_tree.nodes.new("ShaderNodeOutputMaterial").inputs[0])
world = bpy.data.worlds.new("w")
world.use_nodes = True
world.node_tree.nodes["Background"].inputs[0].default_value = (1, 1, 1, 1)
world.node_tree.nodes["Background"].inputs[1].default_value = 0.55
sc.world = world
sc.render.engine = "CYCLES"
sc.cycles.samples = 48
sc.cycles.device = "CPU"
sc.render.film_transparent = True
sc.view_settings.view_transform = "Standard"
sc.render.resolution_x = sc.render.resolution_y = 192
sc.render.image_settings.file_format = "PNG"
sc.render.image_settings.color_mode = "RGBA"
sc.render.filepath = out
bpy.ops.render.render(write_still=True)
