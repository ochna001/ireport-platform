import * as Location from 'expo-location';
import { ChevronDown, ChevronUp, MapPin, Search, X } from 'lucide-react-native';
import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Colors } from '../constants/colors';
import { formatPhilippineAddress, reverseGeocodeWithOSM } from '../lib/geocoding';

const GOOGLE_MAPS_API_KEY = process.env.EXPO_PUBLIC_GOOGLE_MAPS_API_KEY || '';

interface PlaceSuggestion {
  place_id: string;
  description: string;
  structured_formatting?: {
    main_text: string;
    secondary_text: string;
  };
}

interface LocationCardProps {
  location: Location.LocationObject | null;
  title?: string;
  editable?: boolean;
  defaultExpanded?: boolean;
  coordinatesOnExpandOnly?: boolean;
  onLocationChange?: (location: Location.LocationObject) => void;
}

const LocationCard: React.FC<LocationCardProps> = ({
  location,
  title = 'Location',
  editable = false,
  defaultExpanded,
  coordinatesOnExpandOnly = false,
  onLocationChange,
}) => {
  const [address, setAddress] = useState<string>('Loading address...');
  const [expanded, setExpanded] = useState(defaultExpanded ?? editable);
  const [loading, setLoading] = useState(false);
  const [geocodingFailed, setGeocodingFailed] = useState(false);
  const [showAddressSearch, setShowAddressSearch] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [suggestions, setSuggestions] = useState<PlaceSuggestion[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);

  useEffect(() => {
    if (location) {
      reverseGeocode(location.coords.latitude, location.coords.longitude);
    }
  }, [location]);

  const reverseGeocode = async (latitude: number, longitude: number) => {
    try {
      setLoading(true);
      setGeocodingFailed(false);
      const result = await reverseGeocodeWithOSM(latitude, longitude);
      const formattedAddress = formatPhilippineAddress(result.formattedAddress);
      const isCoordinatesOnly = formattedAddress.match(/^-?\d+\.\d+,\s*-?\d+\.\d+$/) ||
                                formattedAddress.includes('Location:') ||
                                formattedAddress === 'Address not found';
      if (isCoordinatesOnly) {
        setGeocodingFailed(true);
        setAddress(`${latitude.toFixed(6)}, ${longitude.toFixed(6)}`);
      } else {
        setAddress(formattedAddress);
      }
    } catch (error) {
      console.error('Reverse geocoding error:', error);
      setGeocodingFailed(true);
      setAddress(`${latitude.toFixed(6)}, ${longitude.toFixed(6)}`);
    } finally {
      setLoading(false);
    }
  };

  const searchAddresses = useCallback(async (query: string) => {
    if (!query || query.length < 3) {
      setSuggestions([]);
      return;
    }
    setSearchLoading(true);
    try {
      const response = await fetch(
        `https://maps.googleapis.com/maps/api/place/autocomplete/json?input=${encodeURIComponent(query)}&components=country:ph&key=${GOOGLE_MAPS_API_KEY}`
      );
      const data = await response.json();
      if (data.status === 'OK' && data.predictions) {
        setSuggestions(data.predictions.slice(0, 5));
      } else {
        setSuggestions([]);
      }
    } catch (error) {
      console.error('Address search error:', error);
      setSuggestions([]);
    } finally {
      setSearchLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      if (searchQuery) searchAddresses(searchQuery);
    }, 300);
    return () => clearTimeout(timer);
  }, [searchQuery, searchAddresses]);

  const selectSuggestion = async (suggestion: PlaceSuggestion) => {
    setSearchLoading(true);
    try {
      const response = await fetch(
        `https://maps.googleapis.com/maps/api/place/details/json?place_id=${suggestion.place_id}&fields=geometry,formatted_address&key=${GOOGLE_MAPS_API_KEY}`
      );
      const data = await response.json();
      if (data.status === 'OK' && data.result?.geometry?.location) {
        const { lat, lng } = data.result.geometry.location;
        if (onLocationChange) {
          const newLocation: Location.LocationObject = {
            coords: {
              latitude: lat, longitude: lng,
              altitude: null, accuracy: null,
              altitudeAccuracy: null, heading: null, speed: null,
            },
            timestamp: Date.now(),
          };
          onLocationChange(newLocation);
        }
        setAddress(formatPhilippineAddress(data.result.formatted_address || suggestion.description));
        setGeocodingFailed(false);
        setShowAddressSearch(false);
        setSearchQuery('');
        setSuggestions([]);
      }
    } catch (error) {
      console.error('Place details error:', error);
    } finally {
      setSearchLoading(false);
    }
  };

  if (!location) {
    return (
      <View style={styles.card}>
        <Text style={styles.label}>{title}</Text>
        <Text style={styles.text}>Location not available</Text>
      </View>
    );
  }

  return (
    <View style={styles.card}>
      <View style={styles.header}>
        <View style={styles.titleRow}>
          <MapPin size={16} color={Colors.primary} />
          <Text style={styles.label}>{title}</Text>
        </View>
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel={expanded ? 'Collapse location details' : 'Expand location details'}
          accessibilityState={{ expanded }}
          onPress={() => setExpanded(!expanded)}
          style={styles.expandButton}
        >
          {expanded ? <ChevronUp size={20} color={Colors.text.secondary} /> : <ChevronDown size={20} color={Colors.text.secondary} />}
        </TouchableOpacity>
      </View>

      {loading ? (
        <ActivityIndicator size="small" color={Colors.primary} style={styles.loader} />
      ) : (
        <View>
          <Text style={styles.address}>{address}</Text>
          {geocodingFailed && editable && (
            <TouchableOpacity style={styles.searchAddressButton} onPress={() => setShowAddressSearch(true)}>
              <Search size={14} color={Colors.primary} />
              <Text style={styles.searchAddressText}>Search for address</Text>
            </TouchableOpacity>
          )}
        </View>
      )}

      {showAddressSearch && (
        <View style={styles.searchContainer}>
          <View style={styles.searchInputRow}>
            <Search size={18} color={Colors.text.secondary} />
            <TextInput
              style={styles.searchInput}
              placeholder="Type address to search..."
              placeholderTextColor={Colors.text.secondary}
              value={searchQuery}
              onChangeText={setSearchQuery}
              autoFocus
            />
            <TouchableOpacity onPress={() => { setShowAddressSearch(false); setSearchQuery(''); setSuggestions([]); }}>
              <X size={20} color={Colors.text.secondary} />
            </TouchableOpacity>
          </View>
          {searchLoading && <ActivityIndicator size="small" color={Colors.primary} style={styles.searchLoader} />}
          {suggestions.length > 0 && (
            <FlatList
              data={suggestions}
              keyExtractor={(item) => item.place_id}
              style={styles.suggestionsList}
              keyboardShouldPersistTaps="handled"
              renderItem={({ item }) => (
                <TouchableOpacity style={styles.suggestionItem} onPress={() => selectSuggestion(item)}>
                  <MapPin size={16} color={Colors.primary} />
                  <View style={styles.suggestionTextContainer}>
                    <Text style={styles.suggestionMainText}>
                      {item.structured_formatting?.main_text || item.description.split(',')[0]}
                    </Text>
                    <Text style={styles.suggestionSecondaryText} numberOfLines={1}>
                      {item.structured_formatting?.secondary_text || item.description}
                    </Text>
                  </View>
                </TouchableOpacity>
              )}
            />
          )}
          {searchQuery.length > 0 && searchQuery.length < 3 && (
            <Text style={styles.searchHint}>Type at least 3 characters to search</Text>
          )}
        </View>
      )}

      {(!coordinatesOnExpandOnly || expanded) && (
        <Text style={styles.coordinates}>
          {location.coords.latitude.toFixed(6)}, {location.coords.longitude.toFixed(6)}
        </Text>
      )}

      {expanded && (
        <View style={styles.mapContainer}>
          <View style={styles.mapPlaceholder}>
            <MapPin size={48} color={Colors.primary} />
            <Text style={styles.mapPlaceholderTitle}>Map not available on web</Text>
            <Text style={styles.mapPlaceholderText}>
              Location: {location.coords.latitude.toFixed(6)}, {location.coords.longitude.toFixed(6)}
            </Text>
            <Text style={styles.mapPlaceholderSubtext}>
              Use a development build for interactive maps
            </Text>
          </View>
        </View>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  card: {
    backgroundColor: Colors.white,
    borderRadius: 12,
    padding: 16,
    marginBottom: 16,
    borderLeftWidth: 4,
    borderLeftColor: Colors.primary,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  label: {
    fontSize: 14,
    fontWeight: '600',
    color: Colors.text.primary,
  },
  expandButton: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  address: {
    fontSize: 14,
    color: Colors.text.primary,
    marginBottom: 4,
    lineHeight: 20,
  },
  coordinates: {
    fontSize: 12,
    color: Colors.text.secondary,
    fontFamily: 'monospace',
    marginTop: 8,
  },
  loader: {
    marginVertical: 8,
  },
  text: {
    fontSize: 14,
    color: Colors.text.secondary,
  },
  mapContainer: {
    marginTop: 12,
    borderRadius: 8,
    overflow: 'hidden',
    height: 180,
  },
  mapPlaceholder: {
    flex: 1,
    backgroundColor: Colors.background,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
    height: 180,
  },
  mapPlaceholderTitle: {
    fontSize: 16,
    fontWeight: '600',
    color: Colors.text.primary,
    marginTop: 12,
    marginBottom: 4,
  },
  mapPlaceholderText: {
    fontSize: 13,
    color: Colors.text.secondary,
    textAlign: 'center',
    marginVertical: 4,
  },
  mapPlaceholderSubtext: {
    fontSize: 12,
    color: Colors.text.light,
    textAlign: 'center',
    marginTop: 4,
  },
  searchAddressButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 8,
    paddingVertical: 8,
    paddingHorizontal: 12,
    backgroundColor: Colors.primary + '15',
    borderRadius: 8,
    alignSelf: 'flex-start',
  },
  searchAddressText: {
    fontSize: 13,
    color: Colors.primary,
    fontWeight: '600',
  },
  searchContainer: {
    marginTop: 12,
    backgroundColor: '#F8F9FA',
    borderRadius: 12,
    padding: 12,
    borderWidth: 1,
    borderColor: Colors.secondary,
  },
  searchInputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  searchInput: {
    flex: 1,
    fontSize: 15,
    color: Colors.text.primary,
    paddingVertical: 8,
  },
  searchLoader: {
    marginTop: 12,
  },
  suggestionsList: {
    marginTop: 12,
    maxHeight: 200,
  },
  suggestionItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 12,
    paddingHorizontal: 8,
    borderBottomWidth: 1,
    borderBottomColor: '#E5E7EB',
  },
  suggestionTextContainer: {
    flex: 1,
  },
  suggestionMainText: {
    fontSize: 14,
    fontWeight: '600',
    color: Colors.text.primary,
  },
  suggestionSecondaryText: {
    fontSize: 12,
    color: Colors.text.secondary,
    marginTop: 2,
  },
  searchHint: {
    fontSize: 12,
    color: Colors.text.secondary,
    fontStyle: 'italic',
    marginTop: 12,
    textAlign: 'center',
  },
});

export default LocationCard;
