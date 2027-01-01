using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Noise2Quite.Api.Data.Migrations
{
    /// <summary>
    /// The stations of Charleroi and Liège are called VNT1xx and VNT2xx and stand at another address. What an administrator changed
    /// online (cone, settings, on or off) is kept under the number of the station: it follows, otherwise the old station would come back beside the new one.
    /// </summary>
    public partial class VirtualNoiseTerminals : Migration
    {
        private sealed record Place(string Id, string Name, double Lat, double Lon, double GroundM);

        private static readonly (string Airport, Place Old, Place New)[] Moves =
        [
            ("EBCI", new("F101", "Rue Bruhaute, Jumet", 50.447881, 4.415839, 169.5), new("VNT101", "Rue du Citoyen, Jumet", 50.447521, 4.414678, 169.1)),
            ("EBCI", new("F102", "Rue du Vigneron, Jumet", 50.446036, 4.422934, 169.7), new("VNT102", "Rue Léopold Jacqmain, Jumet", 50.446321, 4.423915, 168.6)),
            ("EBCI", new("F103", "Rue Docteur Pircard, Jumet", 50.452386, 4.415744, 147.5), new("VNT103", "Rue de l'Hôtel-Dieu, Jumet", 50.452081, 4.414699, 145.6)),
            ("EBCI", new("F104", "Rue du Chiffon Rouge, Roux", 50.442339, 4.392556, 115.7), new("VNT104", "Rue de l'Abbaye de Liessies, Roux", 50.442067, 4.391606, 120.7)),
            ("EBCI", new("F105", "Rue Sous le Bois, Roux", 50.447006, 4.400517, 121.4), new("VNT105", "Rue Sous-le-Bois 61, Roux", 50.447241, 4.401314, 123.5)),
            ("EBCI", new("F106", "Rue Beaurin et Jonet, Wangenies", 50.479864, 4.519573, 152.4), new("VNT106", "Rue Beaurin et Jonet 52, Wangenies", 50.480087, 4.520801, 150.9)),
            ("EBCI", new("F107", "Rue Maximilien Wattelar, Jumet", 50.444072, 4.411161, 175.4), new("VNT107", "Rue de la Madeleine, Jumet", 50.443845, 4.410343, 172.3)),
            ("EBCI", new("F108", "Avenue Brunard, Fleurus", 50.486658, 4.546280, 153.3), new("VNT108", "Chemin de Mons, Fleurus", 50.487413, 4.546779, 151.1)),
            ("EBCI", new("F109", "Chaussée de Charleroi, Sombreffe", 50.490352, 4.562389, 147.2), new("VNT109", "Rue de Plomcot, Sombreffe", 50.490320, 4.563675, 147.7)),
            ("EBCI", new("F110", "Rue Émile Vandervelde, Forchies", 50.423570, 4.327381, 175.5), new("VNT110", "Cour Esmanne, Forchies", 50.424389, 4.327314, 172.0)),
            ("EBCI", new("F111", "Rue de la Baille, Courcelles", 50.438522, 4.352075, 182.7), new("VNT111", "Rue de la Baille 63, Courcelles", 50.438148, 4.351776, 179.0)),
            ("EBCI", new("F112", "Rue des Liserons, Goutroux", 50.424653, 4.357708, 182.8), new("VNT112", "Rue Cité Nouvelle, Goutroux", 50.424622, 4.357071, 182.0)),
            ("EBCI", new("F114", "Rue de la source, Anderlues", 50.409831, 4.277167, 172.2), new("VNT114", "Rue de la Perche, Anderlues", 50.409629, 4.276455, 171.0)),
            ("EBCI", new("F116", "Rue de l'Enseignement, Fontaine-l'Evêque", 50.410633, 4.315053, 149.3), new("VNT116", "Rue de la Babelonne, Fontaine-l'Evêque", 50.410902, 4.315958, 146.1)),
            ("EBCI", new("F117", "Rue du Terril, Forchies", 50.431500, 4.314919, 163.5), new("VNT117", "Cour Bury, Forchies", 50.431054, 4.314228, 164.0)),
            ("EBCI", new("F118", "Rue Piconette, Sombreffe", 50.505267, 4.611181, 138.8), new("VNT118", "Rue Piconnette 1E, Sombreffe", 50.504523, 4.611452, 132.3)),
            ("EBCI", new("F119", "Rue René Delhaize, Ransart", 50.463214, 4.479092, 182.1), new("VNT119", "Rue René Delhaize 64, Ransart", 50.463228, 4.480376, 180.7)),
            ("EBLG", new("F001", "Rue Franquet, Houtain", 50.738047, 5.608836, 149.1), new("VNT201", "Rue de Slins, Houtain", 50.737274, 5.608377, 150.6)),
            ("EBLG", new("F002", "Rue Noiset, St Georges", 50.588414, 5.370525, 201.1), new("VNT202", "Rue Noiset 13, St Georges", 50.587672, 5.369996, 201.5)),
            ("EBLG", new("F003", "Rue Fond Méan, St Georges", 50.601167, 5.381400, 170.8), new("VNT203", "Chemin des Prés, St Georges", 50.601873, 5.382049, 169.3)),
            ("EBLG", new("F004", "Vinâve des Stréats, Verlaine", 50.605414, 5.321408, 178.7), new("VNT204", "Rue Vinâve des Stréats 26, Verlaine", 50.605824, 5.321459, 173.9)),
            ("EBLG", new("F005", "Rue Caquin, Haneffe", 50.639333, 5.323522, 149.7), new("VNT205", "Rue Tombeux, Haneffe", 50.638755, 5.322615, 146.6)),
            ("EBLG", new("F006", "Rue Bolly Chapon, Seraing", 50.609597, 5.271403, 183.6), new("VNT206", "Rue de Seraing-le-Château, Seraing", 50.609929, 5.272038, 182.4)),
            ("EBLG", new("F007", "Rue Yernawe, St Georges", 50.590758, 5.345225, 199.1), new("VNT207", "Rue Warihet, St Georges", 50.590670, 5.345881, 196.4)),
            ("EBLG", new("F008", "Rue Warfusée, St Georges", 50.594878, 5.358950, 173.6), new("VNT208", "Rue Tige des Monts, St Georges", 50.594789, 5.357663, 173.1)),
            ("EBLG", new("F009", "Place Verte, Stockay", 50.580833, 5.355417, 205.1), new("VNT209", "Rue Neuve, Stockay", 50.581323, 5.356180, 203.5)),
            ("EBLG", new("F010", "Rue Haute Voie, Verlaine", 50.599392, 5.313492, 180.1), new("VNT210", "Rue Haute Voie 15, Verlaine", 50.600185, 5.313787, 179.7)),
            ("EBLG", new("F011", "Rue Albert 1er, St Georges", 50.601142, 5.356006, 182.9), new("VNT211", "Rue Albert Ier 18, St Georges", 50.600780, 5.355451, 181.3)),
            ("EBLG", new("F012", "Rue Barbe d'Or, Aineffe", 50.621917, 5.254750, 182.1), new("VNT212", "Rue Barbe d'Or 22, Aineffe", 50.622667, 5.255237, 180.0)),
            ("EBLG", new("F013", "Rue Bois Léon, Verlaine", 50.586914, 5.308678, 193.3), new("VNT213", "Rue Bois Léon 23, Verlaine", 50.587598, 5.309347, 192.6)),
            ("EBLG", new("F014", "Rue Léon Labaye, Juprelle", 50.718897, 5.573164, 150.3), new("VNT214", "Rue Léon Labye 18, Juprelle", 50.719265, 5.573706, 148.0)),
            ("EBLG", new("F015", "Rue du Brouck, Juprelle", 50.688839, 5.526217, 158.8), new("VNT215", "Rue du Brouck 9, Juprelle", 50.688271, 5.525313, 160.3)),
            ("EBLG", new("F016", "Rue de Chapon-Seraing, Verlaine", 50.619617, 5.295347, 173.2), new("VNT216", "Rue de Chapon-Seraing 10, Verlaine", 50.619754, 5.296617, 168.1)),
            ("EBLG", new("F017", "Rue de la Pommeraie, Wonck", 50.764885, 5.630607, 70.9), new("VNT217", "Grand Route, Wonck", 50.765545, 5.631369, 69.8)),
        ];

        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            foreach (var (airport, old, now) in Moves) Move(migrationBuilder, airport, old, now);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            foreach (var (airport, old, now) in Moves) Move(migrationBuilder, airport, now, old);
        }

        private static void Move(MigrationBuilder migrationBuilder, string airport, Place from, Place to)
        {
            // OR IGNORE: a number already taken must not keep the site from starting.
            migrationBuilder.Sql(FormattableString.Invariant(
                $"UPDATE OR IGNORE NoisePoints SET PointId = '{to.Id}', Name = '{to.Name.Replace("'", "''")}', Lat = {to.Lat}, Lon = {to.Lon}, GroundM = {to.GroundM} WHERE Airport = '{airport}' AND PointId = '{from.Id}' AND OwnerId IS NULL;"));
            migrationBuilder.Sql($"UPDATE OR IGNORE UserSavedVnps SET VnpId = '{to.Id}' WHERE VnpId = '{from.Id}';");
        }
    }
}
